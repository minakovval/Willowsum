import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  bankDirectory,
  createAccountCandidates,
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
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { createAccountCreationGate, createCategoryCreationGate } from "../src/account-creation-gate.ts";
import { createFileCategoryCreation } from "../src/modules/categories/index.ts";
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
          banks: bankDirectory,
          candidates: createAccountCandidates(db.databases.for("accounts")),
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

/** The space's `categories.tree`: its release flag and its plan feature (the gate of «Створити категорію», IMP-08 FR 9). */
const tree = { flag: true, plan: true };
let fileCategories: ReturnType<typeof createFileCategoryCreation>;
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
    create: async (householdId, actor, input) => {
      return real.create(householdId, actor, input);
    },
    setOpeningBalance: (householdId, actor, accountId, balance) =>
      real.setOpeningBalance(householdId, actor, accountId, balance),
  };
  fileCategories = createFileCategoryCreation({
    db: db.databases.for("categories"),
    audit,
    newId: randomUUID,
    clock,
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          categoryCreation: createCategoryCreationGate({
            flags: { isEnabled: async (_h, f) => f !== "categories.tree" || tree.flag },
            entitlements: { isEnabled: async (_h, f) => f !== "categories.tree" || tree.plan },
          }),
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
            categories: fileCategories,
          },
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

/**
 * IMP-08@main-flows FR 7, AC31 (G3 part 3): a card re-issued under a new number is offered as the existing account (the
 * default stays «Створити рахунок»); choosing it writes the rows there and changes nothing of the account. Synthetic.
 */
const CARD_NEW = ["5375", "41", "**", "****", "9031"].join("");
const REVOLUT = text([
  "Bank;Revolut Bank UAB",
  `Card;${CARD_NEW.slice(0, 4)} ${CARD_NEW.slice(4, 8)} ${CARD_NEW.slice(8, 12)} ${CARD_NEW.slice(12)}`,
  "Date;Amount;Currency;Description",
  "01.03.2026;-12.50;EUR;Coffee",
  "02.03.2026;-40.00;EUR;Groceries",
]);

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const flag = (fileId: string) => ({ kind: "flag", fileId, code: "balance-not-checked" });
const apply = (space: Space, batchId: string) =>
  call(space, "POST", `/v1/import/batches/${batchId}/apply`, undefined);

async function accountWith(space: Space, bank: string, last4: string, name = "Старий"): Promise<string> {
  const id = randomUUID();
  const res = await fileAccounts.create(space.householdId, space.accountId, {
    id,
    name,
    bank,
    currency: "EUR",
    number: last4,
  });
  expect(res.kind).toBe("created");
  return id;
}
async function accountRow(id: string) {
  const { rows } = await db.owner.query<Record<string, unknown>>(
    `SELECT to_jsonb(a) AS row FROM accounts.accounts a WHERE id = $1`,
    [id],
  );
  return rows[0]!["row"];
}
async function parsedFile(space: Space) {
  const batch = await parsedBatch(space, [{ name: "revolut.csv", bytes: REVOLUT }], false);
  const parsed = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
  return { ...batch, file: batch.fileIds[0]!, detected: parsed.json().files[0].detected };
}

describe("IMP-08@main-flows FR 7, AC31: a re-issued card is offered as the existing account", () => {
  it("IMP-08@main-flows FR 7: a new number of a bank the space has accounts of is offered as those accounts; the default stays «Створити рахунок» (no account picked)", async () => {
    const space = await newSpace();
    const old = await accountWith(space, "Revolut Bank UAB", "1190");
    const f = await parsedFile(space);
    expect(f.detected.reissuedAccountIds).toEqual([old]);
    expect(f.detected.accountMatch).toBe("none");
    const rows = await call(space, "GET", `/v1/import/batches/${f.batchId}/accounts`);
    expect(rows.statusCode, rows.body).toBe(200);
    const list = rows.json().accounts as {
      decision: string | null;
      accountId: string | null;
      reissuedOf: string[];
    }[];
    expect(list.map((r) => [r.decision, r.accountId, r.reissuedOf])).toEqual([[null, null, [old]]]);
  });

  it("IMP-08@main-flows AC31: no offer when an account ends in the file's number, when the bank is another, or when the space has no account of the bank", async () => {
    const space = await newSpace();
    await accountWith(space, "Revolut Bank UAB", "9031");
    const same = await parsedFile(space);
    expect(same.detected.reissuedAccountIds).toBeUndefined();
    const other = await newSpace();
    await accountWith(other, "ПУМБ", "1190");
    expect((await parsedFile(other)).detected.reissuedAccountIds).toBeUndefined();
    const empty = await newSpace();
    expect((await parsedFile(empty)).detected.reissuedAccountIds).toBeUndefined();
  });

  it("IMP-08@main-flows AC31: two accounts of the bank, one ending in the file's number: that one is picked, no re-issue offer (the other is not offered as new)", async () => {
    const space = await newSpace();
    const same = await accountWith(space, "Revolut Bank UAB", "9031", "Нова картка");
    await accountWith(space, "Revolut Bank UAB", "4417", "Інша картка");
    const f = await parsedFile(space);
    expect(f.detected.reissuedAccountIds).toBeUndefined();
    expect(f.detected.accountMatch).not.toBe("none");
    const rows = await call(space, "GET", `/v1/import/batches/${f.batchId}/accounts`);
    const list = rows.json().accounts as { accountId: string | null; reissuedOf: string[] }[];
    expect(list.every((r) => r.reissuedOf.length === 0)).toBe(true);
    expect(list.some((r) => r.accountId === same)).toBe(true);
  });

  it("IMP-08@main-flows FR 7: another space's accounts are never offered", async () => {
    const space = await newSpace();
    const other = await newSpace();
    await accountWith(other, "Revolut Bank UAB", "1190");
    expect((await parsedFile(space)).detected.reissuedAccountIds).toBeUndefined();
  });

  it("IMP-08@main-flows FR 7: «Це мій наявний» with the offered account writes the rows there and does not change the account", async () => {
    const space = await newSpace();
    const old = await accountWith(space, "Revolut Bank UAB", "1190");
    const before = await accountRow(old);
    const f = await parsedFile(space);
    const res = await decide(space, f.batchId, [
      { kind: "file-account", fileId: f.file, account: "own", action: "existing", accountId: old },
      flag(f.file),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect((await apply(space, f.batchId)).statusCode).toBe(200);
    const { rows } = await db.owner.query<{ account_id: string }>(
      `SELECT account_id FROM transactions.transactions WHERE household_id = $1`,
      [space.householdId],
    );
    expect(rows.map((r) => r.account_id)).toEqual([old, old]);
    expect(await accountRow(old)).toEqual(before);
    const { rows: all } = await db.owner.query(`SELECT 1 FROM accounts.accounts WHERE household_id = $1`, [
      space.householdId,
    ]);
    expect(all).toHaveLength(1);
  });

  it("IMP-08@main-flows FR 7: an offered account of another space is refused as the file's account", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const theirs = await accountWith(other, "Revolut Bank UAB", "1190");
    const f = await parsedFile(space);
    const res = await decide(space, f.batchId, [
      { kind: "file-account", fileId: f.file, account: "own", action: "existing", accountId: theirs },
    ]);
    expect(res.statusCode, res.body).toBe(422);
  });
});
