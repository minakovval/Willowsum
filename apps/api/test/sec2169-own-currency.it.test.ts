import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  createFileAccountCreation,
  type AccountsServices,
} from "../src/modules/accounts/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportCandidates, createImportedTransactions } from "../src/modules/transactions/index.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { leakText } from "./leak-text.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * «Застосувати» (IMP-01@poc FR 11; IMP-04@poc FR 3, FR 4, FR 7, AC9, AC10; #637) on a real PostgreSQL through the real
 * API, the real parse worker and module transactions: nothing is written before the apply; the apply writes each row
 * once (batch, file, row) under the import lock of the account — also for two applies of one batch, or two batches of
 * one account, at once; a retry after a crash goes on where it stopped and writes nothing twice; another space and a
 * scoped member are «not found». Synthetic data only; the
 * clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
let accounts: ReturnType<typeof createAccountDirectory>;
let accountsServices: AccountsServices;
let fileAccounts: ReturnType<typeof createFileAccountCreation>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  eur?: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown, scoped = false) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
        ...(scoped ? { role: "editor", scoped: true } : {}),
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** 1 000,00 → 1 440,00 EUR, its figures agree: nothing to review with its account. */

/** The client address of the uploads: the per-address upload limit (NFR-14 FR 5) counts a describe apart when it sets one. */

async function batchWith(space: Space, parts: readonly { name: string; bytes: Buffer }[]) {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    ...parts.map((p) =>
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${p.name}"\r\nContent-Type: text/csv\r\n\r\n`,
        ),
        p.bytes,
        Buffer.from("\r\n"),
      ]),
    ),
    Buffer.from(`--${boundary}--\r\n`),
  ]);
  const res = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileIds: (res.json().files as { id: string }[]).map((f) => f.id) };
}

/** Runs the space's import queue until nothing is due (the parse jobs, then their audit hand-offs). */
async function work(householdId: string): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: {
          files,
          keys,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          accounts,
          parser: isolatedStatementParser(),
        },
        now: clock.now,
        newId: randomUUID,
      }),
    ],
    households: async () => [householdId],
    retryDelayMs: () => 0,
  });
  try {
    for (let i = 0; i < 8; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

/** A batch of these files parsed for the space's EUR account (or for none). */
async function parsedBatch(
  space: Space,
  parts: readonly { name: string; bytes: Buffer }[] = [{ name: "berezen.csv", bytes: Buffer.alloc(0) }],
  withAccount = true,
) {
  const batch = await batchWith(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({
      fileId,
      ...(withAccount && space.eur !== undefined ? { accountId: space.eur } : {}),
    })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

/** The space's `accounts.manual`: its release flag and its plan feature (the gate of «Створити рахунок», IMP-08 FR 8). */
const manual = { flag: true, plan: true };

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    scanner: testVirusScanner(),
    now: () => new Date(clock.now()),
  });
  accounts = createAccountDirectory(db.databases.for("accounts"));
  const ledger = createLedger(db.databases.for("ledger"));
  const servicesWith = (l: typeof ledger) =>
    createAccountsServices({
      walletUsage: [],
      pendingPostings: [],
      mergeTransactions: [],
      ledger: l,
      liabilities: createLiabilities(db.databases.for("liabilities"), audit),
      keys,
      fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
      audit,
      clock,
      newId: randomUUID,
    });
  accountsServices = servicesWith(ledger);
  const real = createFileAccountCreation(db.databases.for("accounts"), accountsServices);
  fileAccounts = {
    create: (householdId, actor, input) => real.create(householdId, actor, input),
    setOpeningBalance: (householdId, actor, accountId, balance) =>
      real.setOpeningBalance(householdId, actor, accountId, balance),
  };
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: accountsServices,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          accountCreation: createAccountCreationGate({
            flags: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.flag },
            entitlements: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.plan },
          }),
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger,
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
            accounts: fileAccounts,
          },
          preview: { candidates: createImportCandidates(db.databases.for("transactions")) },
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const create = (fileId: string, account: string, extra: object = {}) => ({
  kind: "file-account",
  fileId,
  account,
  action: "create",
  ...extra,
});

/**
 * Reviewer test (PR #2169, security-review): the `own` decision of «Рахунки» sets the currency of a file that names
 * none — only from an open account of the caller's space, only when that account has one currency, only on a file of
 * that batch; another space's account is refused and stores nothing. Synthetic data only.
 */
const NO_CURRENCY = text(["Дата;Опис;Сума", "13.03.2026;Кава;-45.00", "14.03.2026;Хліб;-30.00"]);
const existingOwn = (fileId: string, accountId: string) => ({
  kind: "file-account",
  fileId,
  account: "own",
  action: "existing",
  accountId,
});
async function fileCurrency(fileId: string): Promise<string | null | undefined> {
  const { rows } = await db.owner.query<{ account_currency: string | null }>(
    `SELECT account_currency FROM import_sessions.file_checks WHERE batch_file_id = $1`,
    [fileId],
  );
  return rows[0]?.account_currency;
}
async function manualAccount(space: Space, currency: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Вручну ${currency}`,
    balance: { amount: "10", currency },
    balanceDate: "2026-03-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

describe("IMP-08@main-flows FR 8 (security): the file currency from the `own` decision", () => {
  it("IMP-08@main-flows FR 8: «Це мій наявний» with a one-currency account of the space sets it; «skip» takes it back; «create» sets the made one", async () => {
    const space = await newSpace();
    const eur = await manualAccount(space, "EUR");
    const b = await parsedBatch(space, [{ name: "bez-valiuty.csv", bytes: NO_CURRENCY }], false);
    const file = b.fileIds[0]!;
    expect(await fileCurrency(file)).toBeNull();
    const ok = await decide(space, b.batchId, [existingOwn(file, eur)]);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(await fileCurrency(file)).toBe("EUR");
    expect(
      (
        await decide(space, b.batchId, [
          { kind: "file-account", fileId: file, account: "own", action: "skip" },
        ])
      ).statusCode,
    ).toBe(200);
    expect(await fileCurrency(file)).toBeNull();
    expect(
      (await decide(space, b.batchId, [create(file, "own", { name: "Новий", currency: "UAH" })])).statusCode,
    ).toBe(200);
    expect(await fileCurrency(file)).toBe("UAH");
  });

  it("IMP-08@main-flows FR 8: an account of two currencies gives the file none", async () => {
    const space = await newSpace();
    const two = await manualAccount(space, "EUR");
    const wallet = await call(space, "POST", `/v1/accounts/${two}/wallets`, {
      balance: { amount: "5", currency: "USD" },
      balanceDate: "2026-03-01",
    });
    expect(wallet.statusCode, wallet.body).toBe(200);
    const b = await parsedBatch(space, [{ name: "bez-valiuty.csv", bytes: NO_CURRENCY }], false);
    const file = b.fileIds[0]!;
    expect((await decide(space, b.batchId, [existingOwn(file, two)])).statusCode).toBe(200);
    expect(await fileCurrency(file)).toBeNull();
  });

  it("IMP-08@main-flows FR 8: another space's account is refused and sets no currency; another space cannot decide on this batch", async () => {
    const mine = await newSpace();
    const other = await newSpace();
    const theirs = await manualAccount(other, "GBP");
    const b = await parsedBatch(mine, [{ name: "bez-valiuty.csv", bytes: NO_CURRENCY }], false);
    const file = b.fileIds[0]!;
    const refused = await decide(mine, b.batchId, [existingOwn(file, theirs)]);
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    expect(leakText(refused.body)).not.toContain("GBP");
    expect(await fileCurrency(file)).toBeNull();
    const ownOfOther = await manualAccount(other, "CHF");
    const foreign = await decide(other, b.batchId, [existingOwn(file, ownOfOther)]);
    expect(foreign.statusCode).toBe(404);
    expect(await fileCurrency(file)).toBeNull();
  });
});

/**
 * IMP-08@main-flows FR 7 (defect of the acceptance run, ACC-POC-09): a file that names no account and is bound on
 * «Рахунки» to a card or a loan is read again for that account (the debt's sign is read from the account's kind), keeps
 * its decision, and «Перевірка» compares it with that account's transactions.
 */
describe("IMP-08@main-flows FR 7: «Це мій наявний» with a card or a loan", () => {
  it("IMP-08@main-flows FR 7: the file is parsed again for the card, the decision stays, the duplicate preview names the account; a current account does not read again", async () => {
    const space = await newSpace();
    const card = await call(space, "POST", "/v1/accounts", {
      kind: "credit-card",
      name: "Картка Б",
      balance: { amount: "0", currency: "EUR" },
      balanceDate: "2026-03-01",
    });
    expect(card.statusCode, card.body).toBe(201);
    const cardId = card.json().id as string;
    const b = await parsedBatch(space, [{ name: "bez-valiuty.csv", bytes: NO_CURRENCY }], false);
    const file = b.fileIds[0]!;
    const parseOf = async () =>
      (await call(space, "GET", `/v1/import/batches/${b.batchId}/parse`)).json().files[0] as {
        accountId: string | null;
        state: string;
      };
    expect((await parseOf()).accountId).toBeNull();
    const current = await manualAccount(space, "EUR");
    expect((await decide(space, b.batchId, [existingOwn(file, current)])).statusCode).toBe(200);
    expect(await parseOf()).toMatchObject({ accountId: null, state: "parsed" });
    const ok = await decide(space, b.batchId, [existingOwn(file, cardId)]);
    expect(ok.statusCode, ok.body).toBe(200);
    await work(space.householdId);
    expect(await parseOf()).toMatchObject({ accountId: cardId, state: "parsed" });
    const kept = await call(space, "GET", `/v1/import/batches/${b.batchId}/decisions`);
    expect(JSON.stringify(kept.json())).toContain(cardId);
    const dups = await call(space, "GET", `/v1/import/batches/${b.batchId}/files/${file}/duplicates`);
    expect(dups.statusCode, dups.body).toBe(200);
    expect(dups.json().accountId).toBe(cardId);
  });

  it("IMP-08@main-flows FR 7: «Перевірка» compares an unbound file with the account decided on «Рахунки»", async () => {
    const space = await newSpace();
    const eur = await manualAccount(space, "EUR");
    const b = await parsedBatch(space, [{ name: "bez-valiuty.csv", bytes: NO_CURRENCY }], false);
    const file = b.fileIds[0]!;
    const before = await call(space, "GET", `/v1/import/batches/${b.batchId}/files/${file}/duplicates`);
    expect(before.json().accountId).toBeNull();
    expect((await decide(space, b.batchId, [existingOwn(file, eur)])).statusCode).toBe(200);
    const after = await call(space, "GET", `/v1/import/batches/${b.batchId}/files/${file}/duplicates`);
    expect(after.statusCode, after.body).toBe(200);
    expect(after.json().accountId).toBe(eur);
  });
});

/**
 * IMP-05 FR 10, IMP-08@main-flows FR 7, FR 8: a decision on «Рахунки» replaces the one before until the batch is applied —
 * also after the file was read again for the card or the loan it was bound to: another account, «Створити рахунок» and
 * «Пропустити» are taken, the file is read again for the new choice, and the apply never writes to the first one.
 */
describe("IMP-08@main-flows FR 7: the card / loan choice stays replaceable after the re-read", () => {
  it("IMP-08@main-flows FR 7: after the re-read for a card, «Це мій наявний» with another account, «Створити рахунок» and «Пропустити» are accepted", async () => {
    const space = await newSpace();
    const c = await call(space, "POST", "/v1/accounts", {
      kind: "credit-card",
      name: "Картка В",
      balance: { amount: "0", currency: "EUR" },
      balanceDate: "2026-03-01",
    });
    expect(c.statusCode, c.body).toBe(201);
    const card = c.json().id as string;
    const current = await manualAccount(space, "EUR");
    const b = await parsedBatch(space, [{ name: "bez-valiuty.csv", bytes: NO_CURRENCY }], false);
    const file = b.fileIds[0]!;
    expect((await decide(space, b.batchId, [existingOwn(file, card)])).statusCode).toBe(200);
    await work(space.householdId);
    const again = await decide(space, b.batchId, [existingOwn(file, current)]);
    expect(again.statusCode, again.body).toBe(200);
    await work(space.householdId);
    const parse = (await call(space, "GET", `/v1/import/batches/${b.batchId}/parse`)).json().files[0] as {
      accountId: string | null;
    };
    expect(parse.accountId).not.toBe(card);
    expect(
      (
        await decide(space, b.batchId, [
          { kind: "file-account", fileId: file, account: "own", action: "skip" },
        ])
      ).statusCode,
    ).toBe(200);
    expect(
      (await decide(space, b.batchId, [create(file, "own", { name: "Новий", currency: "UAH" })])).statusCode,
    ).toBe(200);
  });
});
