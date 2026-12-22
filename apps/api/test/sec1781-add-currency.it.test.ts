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
  createAccountsWorkerQueue,
  createWalletProvisioner,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import type { Principal } from "../src/platform/http/route.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * sec1781 (security review of PR #1781), on the setup of imp02-g14b-add-currency.it.test.ts. IMP-02@main-flows FR 3, AC3 (G14 part 2): «Це мій наявний» with «+ додати ще валюту» — the apply makes the wallets of
 * the chosen currencies on the existing single-currency account (module accounts, its own transaction, before the
 * rows are written; the journal account and the audit entry by the hand-off), through the real API on a real
 * PostgreSQL. Without the decision a single-currency account takes no wallet (FR 3 of IMP-02@poc, sec828). Every name
 * and amount is synthetic; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };
/** The space's `accounts.manual`: its release flag and its plan feature (sec1781). */
const manual = { flag: true, plan: true };
/** sec1781: the import write fails after its plan ran (the wallets are made by then). */
const failing = { write: false };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "DELETE",
  url: string,
  body?: unknown,
  as: Partial<Principal> = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...as }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

async function createAccount(space: Space, extra: readonly string[]): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Wise Мультивалютний",
    balanceDate: "2026-01-01",
    balance: { amount: "0", currency: "EUR" },
    ...(extra.length > 0
      ? { extraCurrencies: extra.map((currency) => ({ amount: "0", currency, date: "2026-01-01" })) }
      : {}),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function batchWith(space: Space, bytes: Buffer) {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="wise.csv"\r\nContent-Type: text/csv\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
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

/** Runs the space's import queue and the accounts queue until nothing is due. */
async function work(householdId: string): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: {
          files,
          keys,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          accounts: createAccountDirectory(db.databases.for("accounts")),
          parser: isolatedStatementParser(),
        },
        now: clock.now,
        newId: randomUUID,
      }),
      createAccountsWorkerQueue(db.databases.for("accounts"), {
        ledger,
        liabilities: createLiabilities(db.databases.for("liabilities"), audit),
        audit,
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

async function parsedBatch(space: Space, accountId: string, bytes: Buffer, confirm = true) {
  const batch = await batchWith(space, bytes);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, accountId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  // A file in several currencies has no one sum to check (IMP-05): the user confirms «Залишки не перевірено».
  if (!confirm) return batch;
  const confirmed = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
    decisions: batch.fileIds.map((fileId) => ({ kind: "flag", fileId, code: "balance-not-checked" })),
  });
  expect(confirmed.statusCode, confirmed.body).toBe(200);
  return batch;
}

const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);

async function wallets(householdId: string, accountId: string) {
  const { rows } = await db.owner.query<{ id: string; currency: string; ledger_account_id: string }>(
    `SELECT id, currency, ledger_account_id FROM accounts.subaccounts
      WHERE household_id = $1 AND account_id = $2 ORDER BY currency`,
    [householdId, accountId],
  );
  return rows;
}

async function written(householdId: string, accountId: string) {
  const { rows } = await db.owner.query<{ currency: string; amount: string; subaccount_id: string }>(
    `SELECT t.currency, trim_scale(t.amount)::text AS amount, t.subaccount_id FROM transactions.transactions t
      WHERE t.household_id = $1 AND t.account_id = $2 ORDER BY t.import_batch_id, t.import_row`,
    [householdId, accountId],
  );
  return rows;
}

const HEADER = "Дата;Сума;Валюта;Залишок;Опис";

beforeAll(async () => {
  db = await setupRealModules(3);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  ledger = createLedger(db.databases.for("ledger"));
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    scanner: testVirusScanner(),
    now: () => new Date(clock.now()),
  });
  const accounts = createAccountsServices({
    walletUsage: [],
    pendingPostings: [],
    ledger,
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    keys,
    fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
    audit,
    clock,
    newId: randomUUID,
  });
  const directory = createAccountDirectory(db.databases.for("accounts"));
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          accountCreation: createAccountCreationGate({
            flags: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.flag },
            entitlements: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.plan },
          }),
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts: directory,
            keys,
          },
          apply: {
            transactions: ((real) => ({
              ...real,
              write: (householdId, input, plan) =>
                real.write(householdId, input, async (context) => {
                  const counts = await plan(context);
                  if (failing.write) throw new Error("sec1781: the write fails after the plan");
                  return counts;
                }),
            }))(
              createImportedTransactions(db.databases.for("transactions"), {
                accounts: directory,
                wallets: createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID }),
                ledger,
                audit,
                newId: randomUUID,
                now: clock.now,
              }),
            ),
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

const FILE_ROWS = [
  HEADER,
  "17.03.2026;-5.00;EUR;95.00;Каса Тест",
  "18.03.2026;-7.50;GBP;92.50;Pub Test",
  "19.03.2026;-2.25;GBP;90.25;Pub Test Two",
];

function decide(space: Space, batchId: string, decisions: readonly unknown[]) {
  return call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
}

const pickExisting = (fileId: string, accountId: string, addCurrencies?: string[]) => ({
  kind: "file-account",
  fileId,
  account: "own",
  action: "existing",
  accountId,
  ...(addCurrencies ? { addCurrencies } : {}),
});

async function gbpBatch(space: Space, accountId: string) {
  return parsedBatch(space, accountId, text(FILE_ROWS), false);
}

/** sec1781: a batch of several files, each parsed for its own account (null — none bound). */
async function filesBatch(space: Space, parts: readonly { accountId: string | null; bytes: Buffer }[]) {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    ...parts.flatMap((p, i) => [
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="wise-${i}.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      p.bytes,
      Buffer.from("\r\n"),
    ]),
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
  const fileIds = (res.json().files as { id: string }[]).map((f) => f.id);
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: fileIds.map((fileId, i) => ({ fileId, accountId: parts[i]!.accountId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return { batchId, fileIds };
}

describe("sec1781: «+ додати ще валюту» in the import — roles, scope, accounts.manual, a failed write", () => {
  it("IMP-02@main-flows FR 3: a Viewer cannot decide to add a currency nor apply; no wallet is made", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await gbpBatch(space, account);
    const viewer = { role: "viewer" } as const;
    const decided = await call(
      space,
      "POST",
      `/v1/import/batches/${batch.batchId}/decisions`,
      {
        decisions: [pickExisting(batch.fileIds[0]!, account, ["GBP"])],
      },
      viewer,
    );
    expect(decided.statusCode).toBe(403);
    // The owner decides; the viewer still cannot apply.
    expect(
      (
        await decide(space, batch.batchId, [
          pickExisting(batch.fileIds[0]!, account, ["GBP"]),
          { kind: "flag", fileId: batch.fileIds[0]!, code: "balance-not-checked" },
        ])
      ).statusCode,
    ).toBe(200);
    const applied = await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`, undefined, viewer);
    expect(applied.statusCode).toBe(403);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
  });

  it("IMP-02@main-flows FR 3: a scoped member is refused (403 or 404) on the decision and the apply, with no account data; no wallet is made", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await gbpBatch(space, account);
    const scoped = { role: "editor", scoped: true } as const;
    const decided = await call(
      space,
      "POST",
      `/v1/import/batches/${batch.batchId}/decisions`,
      {
        decisions: [pickExisting(batch.fileIds[0]!, account, ["GBP"])],
      },
      scoped,
    );
    expect([403, 404]).toContain(decided.statusCode);
    expect(leakText(decided.body)).not.toContain(account);
    expect(leakText(decided.body)).not.toContain("GBP");
    expect(
      (
        await decide(space, batch.batchId, [
          pickExisting(batch.fileIds[0]!, account, ["GBP"]),
          { kind: "flag", fileId: batch.fileIds[0]!, code: "balance-not-checked" },
        ])
      ).statusCode,
    ).toBe(200);
    const applied = await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`, undefined, scoped);
    expect([403, 404]).toContain(applied.statusCode);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
  });

  it("IMP-02@main-flows FR 3: an account id of another space with a currency to add — the same 422 as an unknown id, nothing of the other space in the answer", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const account = await createAccount(mine, []);
    const own = await createAccount(theirs, []);
    const theirBatch = await gbpBatch(theirs, own);
    const foreign = await decide(theirs, theirBatch.batchId, [
      pickExisting(theirBatch.fileIds[0]!, account, ["GBP"]),
    ]);
    const unknown = await decide(theirs, theirBatch.batchId, [
      pickExisting(theirBatch.fileIds[0]!, randomUUID(), ["GBP"]),
    ]);
    expect(foreign.statusCode).toBe(422);
    expect(unknown.statusCode).toBe(422);
    expect(foreign.json().code).toBe(unknown.json().code);
    expect(leakText(foreign.body)).not.toContain("Wise");
    expect((await wallets(mine.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
  });

  it("IMP-02@main-flows FR 3: with the space's accounts.manual plan feature off, the decision to add a currency is refused 402 (as «+ додати ще валюту» in the account)", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await gbpBatch(space, account);
    manual.plan = false;
    try {
      const refused = await decide(space, batch.batchId, [pickExisting(batch.fileIds[0]!, account, ["GBP"])]);
      expect(refused.statusCode, refused.body).toBe(402);
      expect(refused.json().code).toBe("PLAN_LIMIT_REACHED");
    } finally {
      manual.plan = true;
    }
  });

  it("IMP-02@main-flows FR 3: with accounts.manual switched off after the decision, the apply is refused 403 and no wallet is made", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await gbpBatch(space, account);
    expect(
      (
        await decide(space, batch.batchId, [
          pickExisting(batch.fileIds[0]!, account, ["GBP"]),
          { kind: "flag", fileId: batch.fileIds[0]!, code: "balance-not-checked" },
        ])
      ).statusCode,
    ).toBe(200);
    manual.flag = false;
    try {
      const applied = await apply(space, batch.batchId);
      expect(applied.statusCode, applied.body).toBe(403);
      expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
    } finally {
      manual.flag = true;
    }
  });

  it("IMP-02@main-flows AC3: the write fails after the wallet is made — no row is written; the retry writes every row once into that one wallet", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await gbpBatch(space, account);
    expect(
      (
        await decide(space, batch.batchId, [
          pickExisting(batch.fileIds[0]!, account, ["GBP"]),
          { kind: "flag", fileId: batch.fileIds[0]!, code: "balance-not-checked" },
        ])
      ).statusCode,
    ).toBe(200);
    failing.write = true;
    try {
      const failed = await apply(space, batch.batchId);
      expect(failed.statusCode).not.toBe(200);
      expect(leakText(failed.body)).not.toContain("sec1781");
    } finally {
      failing.write = false;
    }
    expect(await written(space.householdId, account)).toEqual([]);
    // The wallet stays (accounts is another database): empty, no balance — the retry takes it, makes no second one.
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    const gbp = (await wallets(space.householdId, account)).filter((w) => w.currency === "GBP");
    expect(gbp).toHaveLength(1);
    const rows = await written(space.householdId, account);
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.currency === "GBP").every((r) => r.subaccount_id === gbp[0]!.id)).toBe(true);
  });
  it("IMP-02@main-flows FR 3: a file with no account, «Це мій наявний» naming another space's account with a currency to add — 422 before anything is stored; the apply makes no wallet there", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const account = await createAccount(mine, []);
    const batch = await filesBatch(theirs, [{ accountId: null, bytes: text(FILE_ROWS) }]);
    const foreign = await decide(theirs, batch.batchId, [pickExisting(batch.fileIds[0]!, account, ["GBP"])]);
    expect(foreign.statusCode, foreign.body).toBe(422);
    const list = await call(theirs, "GET", `/v1/import/batches/${batch.batchId}/decisions`);
    expect(leakText(list.body)).not.toContain(account);
    await apply(theirs, batch.batchId);
    expect((await wallets(mine.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
  });

  it("IMP-02@main-flows AC3: «+ додати ще валюту» decided for one account adds nothing to another account of the batch — its GBP rows are refused and it gets no GBP wallet", async () => {
    const space = await newSpace();
    const chosen = await createAccount(space, []);
    const other = await createAccount(space, []);
    const batch = await filesBatch(space, [
      { accountId: chosen, bytes: text(FILE_ROWS) },
      { accountId: other, bytes: text([HEADER, "20.03.2026;-3.00;GBP;87.25;Pub Test Three"]) },
    ]);
    const decided = await decide(space, batch.batchId, [
      pickExisting(batch.fileIds[0]!, chosen, ["GBP"]),
      { kind: "account", fileId: batch.fileIds[1]! },
      { kind: "flag", fileId: batch.fileIds[0]!, code: "balance-not-checked" },
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).not.toBe(200);
    await work(space.householdId);
    expect((await wallets(space.householdId, other)).map((w) => w.currency)).toEqual(["EUR"]);
    expect(await written(space.householdId, other)).toEqual([]);
    expect(await written(space.householdId, chosen)).toEqual([]);
  });
});
