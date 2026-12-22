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
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-02@main-flows FR 3, AC3 (G14 part 2): «Це мій наявний» with «+ додати ще валюту» — the apply makes the wallets of
 * the chosen currencies on the existing single-currency account (module accounts, its own transaction, before the
 * rows are written; the journal account and the audit entry by the hand-off), through the real API on a real
 * PostgreSQL. Without the decision a single-currency account takes no wallet (FR 3 of IMP-02@poc, sec828). Every name
 * and amount is synthetic; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };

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

function call(space: Space, method: "GET" | "POST" | "DELETE", url: string, body?: unknown) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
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
          // «+ додати ще валюту» needs the space's accounts.manual, as the accounts route (sec1781): both on here.
          accountCreation: createAccountCreationGate({
            flags: { isEnabled: async () => true },
            entitlements: { isEnabled: async () => true },
          }),
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts: directory,
            keys,
          },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts: directory,
              wallets: createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID }),
              ledger,
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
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

async function audits(householdId: string, accountId: string) {
  const { rows } = await db.owner.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit.entries WHERE household_id = $1 AND entity_id = $2`,
    [householdId, accountId],
  );
  return Number(rows[0]!.n);
}

describe("IMP-02@main-flows FR 3, AC3 (G14 part 2): «+ додати ще валюту» of an existing account, applied", () => {
  it("IMP-02@main-flows AC3: «Revolut» in EUR, a file with EUR and GBP rows, GBP chosen — after the apply the account has EUR and GBP wallets and the GBP rows are written to the GBP wallet", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await gbpBatch(space, account);
    // Before the decision the account does not fit the file: the person is asked to confirm the account.
    const early = await apply(space, batch.batchId);
    expect(early.statusCode).not.toBe(200);
    const decided = await decide(space, batch.batchId, [
      pickExisting(batch.fileIds[0]!, account, ["GBP"]),
      ...batch.fileIds.map((fileId) => ({ kind: "flag", fileId, code: "balance-not-checked" })),
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    const rows = await written(space.householdId, account);
    // Money per currency, never summed across currencies: each row keeps its own currency and its own wallet.
    expect(rows.map((r) => [r.currency, r.amount])).toEqual([
      ["EUR", "-5"],
      ["GBP", "-7.5"],
      ["GBP", "-2.25"],
    ]);
    const w = new Map((await wallets(space.householdId, account)).map((x) => [x.currency, x.id]));
    expect(rows.map((r) => r.subaccount_id)).toEqual([w.get("EUR"), w.get("GBP"), w.get("GBP")]);
    expect(await audits(space.householdId, account)).toBeGreaterThan(0);
  });

  it("IMP-02@main-flows AC3: an account with no decision to add — the GBP rows are refused, no wallet is made, nothing is written", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await gbpBatch(space, account);
    const confirmed = await decide(space, batch.batchId, [
      { kind: "account", fileId: batch.fileIds[0]! },
      { kind: "flag", fileId: batch.fileIds[0]!, code: "balance-not-checked" },
    ]);
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).not.toBe(200);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
    expect(await written(space.householdId, account)).toEqual([]);
  });

  it("IMP-02@main-flows AC3: two simultaneous applies of the same import — exactly one GBP wallet, every row written once, none lost", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await gbpBatch(space, account);
    const decided = await decide(space, batch.batchId, [
      pickExisting(batch.fileIds[0]!, account, ["GBP"]),
      { kind: "flag", fileId: batch.fileIds[0]!, code: "balance-not-checked" },
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    const results = await Promise.all([apply(space, batch.batchId), apply(space, batch.batchId)]);
    expect(results.map((r) => r.statusCode)).toContain(200);
    await work(space.householdId);
    const gbp = (await wallets(space.householdId, account)).filter((w) => w.currency === "GBP");
    expect(gbp).toHaveLength(1);
    expect(await written(space.householdId, account)).toHaveLength(3);
    // A third apply, after both: the same answer, nothing added (idempotent).
    const again = await apply(space, batch.batchId);
    expect(again.statusCode, again.body).toBe(200);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    expect(await written(space.householdId, account)).toHaveLength(3);
  });

  it("IMP-02@main-flows AC3: an apply and a manual «+ додати ще валюту» GBP at the same time — one GBP wallet, no lost row", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await gbpBatch(space, account);
    const decided = await decide(space, batch.batchId, [
      pickExisting(batch.fileIds[0]!, account, ["GBP"]),
      { kind: "flag", fileId: batch.fileIds[0]!, code: "balance-not-checked" },
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    const [applied, added] = await Promise.all([
      apply(space, batch.batchId),
      call(space, "POST", `/v1/accounts/${account}/wallets`, {
        balance: { amount: "0", currency: "GBP" },
        balanceDate: "2026-11-01",
      }),
    ]);
    expect([200, 409, 422]).toContain(added.statusCode);
    await work(space.householdId);
    expect((await wallets(space.householdId, account)).filter((w) => w.currency === "GBP")).toHaveLength(1);
    if (applied.statusCode === 200) expect(await written(space.householdId, account)).toHaveLength(3);
  });

  it("IMP-02@main-flows FR 3: a currency the file does not have is refused (422) and nothing is stored; a list over 20 is refused", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await gbpBatch(space, account);
    const notInFile = await decide(space, batch.batchId, [pickExisting(batch.fileIds[0]!, account, ["JPY"])]);
    expect(notInFile.statusCode).toBe(422);
    const tooMany = await decide(space, batch.batchId, [
      pickExisting(
        batch.fileIds[0]!,
        account,
        Array.from({ length: 21 }, () => "GBP"),
      ),
    ]);
    expect([400, 422]).toContain(tooMany.statusCode);
    const lower = await decide(space, batch.batchId, [pickExisting(batch.fileIds[0]!, account, ["gbp"])]);
    expect([400, 422]).toContain(lower.statusCode);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
  });

  it("IMP-02@main-flows FR 3: permission — another space cannot decide on the batch or name an account of this space; no wallet is made", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const account = await createAccount(mine, []);
    const batch = await gbpBatch(mine, account);
    const intruder = await decide(theirs, batch.batchId, [pickExisting(batch.fileIds[0]!, account, ["GBP"])]);
    expect(intruder.statusCode).toBeGreaterThanOrEqual(400);
    // Their own batch, naming my account: one answer with an unknown account (П-5).
    const own = await createAccount(theirs, []);
    const theirBatch = await gbpBatch(theirs, own);
    const foreign = await decide(theirs, theirBatch.batchId, [
      pickExisting(theirBatch.fileIds[0]!, account, ["GBP"]),
    ]);
    expect(foreign.statusCode).toBe(422);
    expect((await wallets(mine.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
    const stranger = await apply(theirs, batch.batchId);
    expect([403, 404]).toContain(stranger.statusCode);
    expect((await wallets(mine.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
  });

  it("IMP-02@main-flows FR 3: the provisioner with no decision still refuses a single-currency account; with the decision it adds only the chosen currency", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const p = createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID });
    expect(await p.ensureWallets(space.householdId, space.accountId, account, ["GBP"])).toBeNull();
    expect(await p.ensureWallets(space.householdId, space.accountId, account, ["GBP"], ["PLN"])).toBeNull();
    expect(
      await p.ensureWallets(space.householdId, space.accountId, account, ["GBP"], ["GBP"]),
    ).not.toBeNull();
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
  });
});
