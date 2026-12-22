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
  createImportedAccountRollback,
  createWalletProvisioner,
  type AccountsServices,
  type WalletProvisioner,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import {
  createImportedTransactions,
  createTransactionPendingPostings,
  createTransactionWalletUsage,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import {
  createCategoriesServices,
  createCategoryDirectory,
  createImportedCategoryRemoval,
} from "../src/modules/categories/index.ts";
import { createTransactionCategoryRead } from "../src/modules/categorization/index.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-16@main-flows FR 3 (owner, 2026-12-14, #1782): «Скасувати імпорт» takes away a currency (wallet) the import added
 * to an existing account when it has no other records, and keeps it (with the reason in the dialog) otherwise — through
 * the real API, accounts, transactions, journal and the accounts' queue on a real PostgreSQL. Every name and amount is
 * synthetic; the clock is the test's.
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
let accountsServices: AccountsServices;
/** Fails the next write after its wallet was made (a crash between the two databases). */
const failAfterWallet = { on: false };

/** The provisioner as the test's «crash»: once `failAfterWallet.on`, the call that made a wallet then fails (the wallet stays). */
function crashingWallets(provisioner: WalletProvisioner): WalletProvisioner {
  return {
    ensureWallets: async (...args) => {
      const done = await provisioner.ensureWallets(...args);
      if (failAfterWallet.on && done !== null) {
        failAfterWallet.on = false;
        throw new Error("synthetic crash after the wallet was made");
      }
      return done;
    },
  };
}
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
      createImportSessionsWorkerQueue(
        db.databases.for("import-sessions"),
        audit,
        {
          modules: {
            files,
            keys,
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts: createAccountDirectory(db.databases.for("accounts")),
            parser: isolatedStatementParser(),
          },
          now: clock.now,
          newId: randomUUID,
        },
        {
          // IMP-16@poc FR 7: the restore of rows later batches skipped as duplicates (sec1792).
          keys,
          transactions: createImportedTransactions(db.databases.for("transactions"), {
            accounts: createAccountDirectory(db.databases.for("accounts")),
            wallets: crashingWallets(
              createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID }),
            ),
            ledger,
            categories: createTransactionCategoryRead(db.databases.for("categorization")),
            audit,
            newId: randomUUID,
            now: clock.now,
          }),
          // #1802: the restore makes again the wallet the cancelled import added.
          accounts: createImportedAccountRollback(db.databases.for("accounts"), accountsServices),
          now: clock.now,
          newId: randomUUID,
        },
      ),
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

/** The transactions and categories services of the person's own records (a manual GBP record in the wallet). */
function manualRecords() {
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
  return {
    transactions: createTransactionsServices({
      accounts: createAccountDirectory(db.databases.for("accounts")),
      ledger,
      totals: createListTotals({ rates: officialDatedRates(fx), now: clock.now }),
      audit,
      clock,
      newId: randomUUID,
      categories: createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID }),
      flags: { isEnabled: async () => true },
      rates: (requests) => fx.rates(requests),
      duplicates: createDuplicateCheck(),
    }),
    categories: createCategoriesServices({ audit, clock, newId: randomUUID, usage: [] }),
  };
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
  const directory = createAccountDirectory(db.databases.for("accounts"));
  const accounts = createAccountsServices({
    walletUsage: [createTransactionWalletUsage(db.databases.for("transactions"))],
    pendingPostings: [
      createTransactionPendingPostings(db.databases.for("transactions"), {
        accounts: directory,
        ledger,
        audit,
      }),
    ],
    mergeTransactions: [],
    ledger,
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    keys,
    fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
    audit,
    clock,
    newId: randomUUID,
  });
  accountsServices = accounts;
  const wallets = crashingWallets(
    createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID }),
  );
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        // Many uploads of many spaces in one file; the limits are tested elsewhere (NFR-14).
        rateLimits: "off",
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts,
        ...manualRecords(),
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
            cleanup: {
              accounts: createImportedAccountRollback(db.databases.for("accounts"), accounts),
              categories: createImportedCategoryRemoval({
                db: db.databases.for("categories"),
                audit,
                newId: randomUUID,
                clock,
                usage: [],
              }),
            },
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts: directory,
              wallets,
              ledger,
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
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

const decide = (space: Space, batchId: string, decisions: readonly unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const cancel = (space: Space, batchId: string) =>
  call(space, "POST", `/v1/import/batches/${batchId}/rollback`, {});
const preview = (space: Space, batchId: string) =>
  call(space, "GET", `/v1/import/batches/${batchId}/rollback`);

/** A parsed batch whose decisions add GBP to `accountId`, not yet applied. */
async function decidedBatch(space: Space, accountId: string) {
  const batch = await parsedBatch(space, accountId, text(FILE_ROWS), false);
  const decided = await decide(space, batch.batchId, [
    {
      kind: "file-account",
      fileId: batch.fileIds[0]!,
      account: "own",
      action: "existing",
      accountId,
      addCurrencies: ["GBP"],
    },
    ...batch.fileIds.map((fileId) => ({ kind: "flag", fileId, code: "balance-not-checked" })),
  ]);
  expect(decided.statusCode, decided.body).toBe(200);
  return batch.batchId;
}

async function appliedWithGbp(space: Space, accountId: string): Promise<string> {
  const batchId = await decidedBatch(space, accountId);
  const res = await apply(space, batchId);
  expect(res.statusCode, res.body).toBe(200);
  await work(space.householdId);
  expect((await wallets(space.householdId, accountId)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
  return batchId;
}

const manualGbp = (space: Space, accountId: string) =>
  call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount: "-10.00", currency: "GBP" },
    date: "2026-03-20",
    counterparty: "Синтетичний паб",
  });

/** The GBP records still in force (a rolled-back one is not). */
async function liveGbp(householdId: string, accountId: string): Promise<string[]> {
  const { rows } = await db.owner.query<{ amount: string }>(
    `SELECT trim_scale(amount)::text AS amount FROM transactions.transactions
      WHERE household_id = $1 AND account_id = $2 AND currency = 'GBP' AND rolled_back_at IS NULL ORDER BY amount`,
    [householdId, accountId],
  );
  return rows.map((r) => r.amount);
}

async function addedRows(householdId: string, batchId: string) {
  const { rows } = await db.owner.query<{ account_id: string; currency: string }>(
    `SELECT account_id, currency FROM import_sessions.batch_added_wallets WHERE household_id = $1 AND batch_id = $2`,
    [householdId, batchId],
  );
  return rows;
}

describe("IMP-16@main-flows FR 3 (#1782): a currency the import added to an existing account is part of the cancel", () => {
  it("IMP-16@main-flows FR 3, AC5: GBP added by the import and with no other record — the dialog lists it under «зникне», the cancel removes the GBP wallet, EUR stays", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batchId = await appliedWithGbp(space, account);
    expect(await addedRows(space.householdId, batchId)).toEqual([{ account_id: account, currency: "GBP" }]);
    const shown = (await preview(space, batchId)).json().rollback;
    expect(shown.removal.keepChanged.wallets).toEqual({
      remove: [{ accountId: account, currency: "GBP" }],
      keep: [],
    });
    expect(shown.removal.all.wallets.remove).toEqual([{ accountId: account, currency: "GBP" }]);
    // The account the import only filled stays: the wallet goes, not the account.
    expect(shown.removal.keepChanged.accounts.remove).toEqual([]);
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({ rolledBack: 3, walletsRemoved: 1 });
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
    expect(await call(space, "GET", `/v1/accounts/${account}`).then((r) => r.statusCode)).toBe(200);
  });

  it("IMP-16@main-flows FR 3, AC6: the person added a GBP record of their own to that wallet — the dialog lists it under «лишиться» with the reason, the cancel keeps the wallet and the record", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batchId = await appliedWithGbp(space, account);
    const manual = await manualGbp(space, account);
    expect(manual.statusCode, manual.body).toBe(201);
    const shown = (await preview(space, batchId)).json().rollback;
    expect(shown.removal.keepChanged.wallets.remove).toEqual([]);
    expect(shown.removal.keepChanged.wallets.keep).toEqual([
      { accountId: account, currency: "GBP", reasons: ["elsewhere"] },
    ]);
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({ walletsKept: 1 });
    expect(res.json().rollback.counts.walletsRemoved).toBeUndefined();
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    expect(await liveGbp(space.householdId, account)).toEqual(["-10"]);
  });

  it("IMP-16@main-flows FR 3: the account already had GBP before the import — the import added nothing, so the cancel never touches that wallet", async () => {
    const space = await newSpace();
    const account = await createAccount(space, ["GBP"]);
    const batch = await parsedBatch(space, account, text(FILE_ROWS), false);
    const decided = await decide(space, batch.batchId, [
      { kind: "flag", fileId: batch.fileIds[0]!, code: "balance-not-checked" },
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    expect(await addedRows(space.householdId, batch.batchId)).toEqual([]);
    const res = await cancel(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts.walletsRemoved).toBeUndefined();
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
  });

  it("IMP-16@main-flows FR 3: another space — the cancel of one space never removes a wallet of the other, and the wallet cleanup refuses an account of another space", async () => {
    const mine = await newSpace();
    const other = await newSpace();
    const myAccount = await createAccount(mine, []);
    const otherAccount = await createAccount(other, []);
    const myBatch = await appliedWithGbp(mine, myAccount);
    const otherBatch = await appliedWithGbp(other, otherAccount);
    // The other space cannot see or cancel my batch.
    expect((await cancel(other, myBatch)).statusCode).toBe(404);
    expect((await preview(other, myBatch)).statusCode).toBe(404);
    expect((await cancel(mine, myBatch)).statusCode).toBe(200);
    expect((await wallets(mine.householdId, myAccount)).map((w) => w.currency)).toEqual(["EUR"]);
    expect((await wallets(other.householdId, otherAccount)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    // The negative test on the query itself: a wallet of the other space asked through my household is not found.
    const rollback = createImportedAccountRollback(db.databases.for("accounts"), accountsServices);
    const actor = mine.accountId;
    expect(await rollback.removeImportedWallet(mine.householdId, actor, otherAccount, "GBP")).toEqual({
      kind: "not-found",
    });
    expect(await rollback.walletCurrencies(mine.householdId, otherAccount)).toBeNull();
    expect((await wallets(other.householdId, otherAccount)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    expect((await cancel(other, otherBatch)).statusCode).toBe(200);
  });

  it("IMP-16@main-flows FR 3: the cancel and a new GBP record of the person at the same time — either the record is made and the wallet stays, or the wallet goes and the record is refused; never a record on a missing wallet", async () => {
    for (let round = 0; round < 3; round++) {
      const space = await newSpace();
      const account = await createAccount(space, []);
      const batchId = await appliedWithGbp(space, account);
      const [cancelled, manual] = await Promise.all([cancel(space, batchId), manualGbp(space, account)]);
      expect(cancelled.statusCode, cancelled.body).toBe(200);
      const left = (await wallets(space.householdId, account)).map((w) => w.currency);
      if (manual.statusCode === 201) {
        expect(left).toEqual(["EUR", "GBP"]);
        expect(await liveGbp(space.householdId, account)).toEqual(["-10"]);
      } else {
        expect(manual.statusCode, manual.body).toBeGreaterThanOrEqual(400);
        expect(left).toEqual(["EUR"]);
      }
      const { rows } = await db.owner.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM transactions.transactions t
          WHERE t.household_id = $1 AND t.rolled_back_at IS NULL AND t.currency = 'GBP'
            AND NOT EXISTS (SELECT 1 FROM accounts.subaccounts s WHERE s.household_id = t.household_id AND s.id = t.subaccount_id)`,
        [space.householdId],
      );
      expect(rows[0]!.n).toBe("0");
    }
  });

  it("IMP-16@main-flows FR 3: a write that fails after the wallet was made leaves the wallet and its record; the second apply reuses the wallet, and the cancel then removes it", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batchId = await decidedBatch(space, account);
    failAfterWallet.on = true;
    const failed = await apply(space, batchId);
    await work(space.householdId);
    expect(failAfterWallet.on).toBe(false);
    expect(failed.statusCode).not.toBe(200);
    const afterFail = await wallets(space.householdId, account);
    expect(afterFail.map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    // The intent was written before the write: the wallet is still the batch's own.
    expect(await addedRows(space.householdId, batchId)).toEqual([{ account_id: account, currency: "GBP" }]);
    expect(await written(space.householdId, account)).toEqual([]);
    const again = await apply(space, batchId);
    expect(again.statusCode, again.body).toBe(200);
    await work(space.householdId);
    const afterRetry = await wallets(space.householdId, account);
    expect(afterRetry.map((w) => [w.currency, w.id])).toEqual(afterFail.map((w) => [w.currency, w.id]));
    expect((await written(space.householdId, account)).map((r) => r.currency)).toEqual(["EUR", "GBP", "GBP"]);
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
  });

  it("IMP-16@main-flows FR 3: the account's main currency, a wallet that is not there any more and a closed account are never removed by the wallet cleanup", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    await appliedWithGbp(space, account);
    const rollback = createImportedAccountRollback(db.databases.for("accounts"), accountsServices);
    expect(await rollback.removeImportedWallet(space.householdId, space.accountId, account, "EUR")).toEqual({
      kind: "kept",
    });
    expect(await rollback.removeImportedWallet(space.householdId, space.accountId, account, "USD")).toEqual({
      kind: "already",
    });
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = '2026-11-21' WHERE household_id = $1 AND id = $2`,
      [space.householdId, account],
    );
    expect(await rollback.removeImportedWallet(space.householdId, space.accountId, account, "GBP")).toEqual({
      kind: "kept",
    });
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
  });
});

describe("IMP-16@main-flows FR 3 (sec1792): records besides the import's own keep the added wallet", () => {
  it("IMP-16@main-flows FR 3: the person updated the GBP balance after the import — the adjustment is another record, so the cancel keeps the wallet", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batchId = await appliedWithGbp(space, account);
    const updated = await call(space, "POST", `/v1/accounts/${account}/balance`, {
      balance: { amount: "40.00", currency: "GBP" },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    await work(space.householdId);
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts.walletsRemoved).toBeUndefined();
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
  });

  it("IMP-16@main-flows FR 3, IMP-16@poc FR 7: a later import skipped GBP rows as duplicates of this one — after the cancel those rows are written in GBP, so the wallet is not taken away from under them", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const first = await appliedWithGbp(space, account);
    const later = await parsedBatch(
      space,
      account,
      text([
        HEADER,
        "18.03.2026;-7.50;GBP;92.50;Pub Test",
        "19.03.2026;-2.25;GBP;90.25;Pub Test Two",
        "21.03.2026;-3.00;EUR;87.25;Каса Тест Два",
      ]),
    );
    const applied = await apply(space, later.batchId);
    expect(applied.statusCode, applied.body).toBe(200);
    await work(space.householdId);
    const skipped = await db.owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM import_sessions.skipped_rows WHERE household_id = $1 AND of_batch_id = $2`,
      [space.householdId, first],
    );
    expect(skipped.rows[0]!.n).toBe("2");
    const shown = (await preview(space, first)).json().rollback;
    expect(shown.removal.all.wallets).toEqual({
      remove: [],
      keep: [{ accountId: account, currency: "GBP", reasons: ["elsewhere"] }],
    });
    const res = await cancel(space, first);
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    // The later batch's GBP rows are in force again, in a GBP wallet that exists.
    expect(await liveGbp(space.householdId, account)).toEqual(["-2.25", "-7.5"]);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    const { rows } = await db.owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM transactions.transactions t
        WHERE t.household_id = $1 AND t.rolled_back_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM accounts.subaccounts s WHERE s.household_id = t.household_id AND s.id = t.subaccount_id)`,
      [space.householdId],
    );
    expect(rows[0]!.n).toBe("0");
  });

  /** The later import's two GBP rows skipped as duplicates of the first; the first is cancelled; then the GBP wallet is removed before the restore job runs. */
  async function cancelledWithoutWallet(space: Space, account: string) {
    const first = await appliedWithGbp(space, account);
    const later = await parsedBatch(
      space,
      account,
      text([
        HEADER,
        "18.03.2026;-7.50;GBP;92.50;Pub Test",
        "19.03.2026;-2.25;GBP;90.25;Pub Test Two",
        "21.03.2026;-3.00;EUR;87.25;Каса Тест Два",
      ]),
    );
    expect((await apply(space, later.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    const res = await cancel(space, first);
    expect(res.statusCode, res.body).toBe(200);
    // The restore job is queued, not run: the wallet is empty and the person removes it («Прибрати валюту»).
    const rollback = createImportedAccountRollback(db.databases.for("accounts"), accountsServices);
    expect(
      await rollback.removeImportedWallet(space.householdId, space.accountId, account, "GBP"),
    ).toMatchObject({
      kind: "removed",
    });
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
    return { first, later: later.batchId };
  }

  it("IMP-16@main-flows FR 3, IMP-16@poc FR 7: the GBP wallet is gone when the restore runs — it is made again, the later batch's GBP rows point at it and no row names a missing wallet", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const { later } = await cancelledWithoutWallet(space, account);
    await work(space.householdId);
    const now = await wallets(space.householdId, account);
    expect(now.map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    expect(await liveGbp(space.householdId, account)).toEqual(["-2.25", "-7.5"]);
    const { rows } = await db.owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM transactions.transactions t
        WHERE t.household_id = $1 AND t.rolled_back_at IS NULL AND t.currency = 'GBP'
          AND t.subaccount_id = (SELECT id FROM accounts.subaccounts WHERE household_id = $1 AND account_id = $2 AND currency = 'GBP')`,
      [space.householdId, account],
    );
    expect(rows[0]!.n).toBe("2");
    const record = await db.owner.query<{ batch_id: string }>(
      `SELECT batch_id FROM import_sessions.batch_added_wallets WHERE household_id = $1 AND account_id = $2 AND currency = 'GBP' AND batch_id = $3`,
      [space.householdId, account, later],
    );
    expect(record.rowCount).toBe(1);
  });

  it("IMP-16@main-flows FR 3, IMP-16@poc FR 7 (#1814): the restore's write fails right after it made the GBP wallet — the retry records the wallet for the later batch, so the later batch's cancel still removes it", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const { later } = await cancelledWithoutWallet(space, account);
    failAfterWallet.on = true;
    await work(space.householdId);
    expect(failAfterWallet.on).toBe(false);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    expect(await liveGbp(space.householdId, account)).toEqual(["-2.25", "-7.5"]);
    const record = await db.owner.query(
      `SELECT 1 FROM import_sessions.batch_added_wallets WHERE household_id = $1 AND account_id = $2 AND currency = 'GBP' AND batch_id = $3`,
      [space.householdId, account, later],
    );
    expect(record.rowCount).toBe(1);
    const res = await cancel(space, later);
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
  });

  it("IMP-16@main-flows FR 3: cancel, restore, cancel — the second cancel (of the later batch) takes the made-again wallet away once more", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const { later } = await cancelledWithoutWallet(space, account);
    await work(space.householdId);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    const res = await cancel(space, later);
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
    expect(await liveGbp(space.householdId, account)).toEqual([]);
  });

  it("IMP-16@main-flows FR 3: another space — the restore of one space makes no wallet in the other and records nothing there", async () => {
    const mine = await newSpace();
    const other = await newSpace();
    const mineAccount = await createAccount(mine, []);
    const otherAccount = await createAccount(other, []);
    await cancelledWithoutWallet(mine, mineAccount);
    await work(mine.householdId);
    expect((await wallets(mine.householdId, mineAccount)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    expect((await wallets(other.householdId, otherAccount)).map((w) => w.currency)).toEqual(["EUR"]);
    const { rows } = await db.owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM import_sessions.batch_added_wallets WHERE household_id = $1`,
      [other.householdId],
    );
    expect(rows[0]!.n).toBe("0");
  });

  it("IMP-16@main-flows FR 3: an empty main-currency wallet and an empty wallet of a closed account are still never removed by the wallet cleanup", async () => {
    const space = await newSpace();
    const rollback = createImportedAccountRollback(db.databases.for("accounts"), accountsServices);
    // Nothing else holds them, so only the guard keeps them.
    const plain = await createAccount(space, []);
    expect(await rollback.removeImportedWallet(space.householdId, space.accountId, plain, "EUR")).toEqual({
      kind: "kept",
    });
    expect((await wallets(space.householdId, plain)).map((w) => w.currency)).toEqual(["EUR"]);
    const closed = await createAccount(space, ["GBP"]);
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = '2026-11-21' WHERE household_id = $1 AND id = $2`,
      [space.householdId, closed],
    );
    expect(await rollback.removeImportedWallet(space.householdId, space.accountId, closed, "GBP")).toEqual({
      kind: "kept",
    });
    expect((await wallets(space.householdId, closed)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
  });

  it("IMP-16@main-flows FR 6 (#1801): the person updated the GBP balance — the dialog lists the wallet under «лишиться» in both modes, the same as the cancel keeps it", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batchId = await appliedWithGbp(space, account);
    const updated = await call(space, "POST", `/v1/accounts/${account}/balance`, {
      balance: { amount: "40.00", currency: "GBP" },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    await work(space.householdId);
    const { removal } = (await preview(space, batchId)).json().rollback;
    for (const mode of [removal.keepChanged, removal.all]) {
      expect(mode.wallets.remove).toEqual([]);
      expect(mode.wallets.keep).toEqual([{ accountId: account, currency: "GBP", reasons: ["elsewhere"] }]);
    }
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({ walletsKept: 1 });
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
  });

  it("IMP-16@main-flows FR 6 (#1801): the person set a GBP opening balance — the dialog lists the wallet under «лишиться», the same as the cancel keeps it", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    await db.owner.query(
      `UPDATE accounts.accounts SET source = 'import' WHERE household_id = $1 AND id = $2`,
      [space.householdId, account],
    );
    const batchId = await appliedWithGbp(space, account);
    const set = await call(space, "POST", `/v1/accounts/${account}/opening-balance`, {
      balance: { amount: "40.00", currency: "GBP" },
    });
    expect(set.statusCode, set.body).toBe(200);
    await work(space.householdId);
    const { removal } = (await preview(space, batchId)).json().rollback;
    expect(removal.all.wallets.remove).toEqual([]);
    expect(removal.keepChanged.wallets.keep).toEqual([
      { accountId: account, currency: "GBP", reasons: ["elsewhere"] },
    ]);
    const res = await cancel(space, batchId);
    expect(res.json().rollback.counts).toMatchObject({ walletsKept: 1 });
  });

  it("IMP-16@main-flows FR 6 (#1801, sec1807): the account was closed after the import — the dialog lists the GBP wallet under «лишиться» in both modes, the same as the cancel's step keeps it", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batchId = await appliedWithGbp(space, account);
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = '2026-11-21' WHERE household_id = $1 AND id = $2`,
      [space.householdId, account],
    );
    const { removal } = (await preview(space, batchId)).json().rollback;
    for (const mode of [removal.keepChanged, removal.all]) {
      expect(mode.wallets.remove).toEqual([]);
      expect(mode.wallets.keep).toEqual([{ accountId: account, currency: "GBP", reasons: ["elsewhere"] }]);
    }
    const rollback = createImportedAccountRollback(db.databases.for("accounts"), accountsServices);
    expect(await rollback.removeImportedWallet(space.householdId, space.accountId, account, "GBP")).toEqual({
      kind: "kept",
    });
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
  });

  it("IMP-16@main-flows FR 3 (#1801, sec1807): walletsKept reads only the caller's space — another space's account, even with a non-zero GBP balance, is not in the set", async () => {
    const owner = await newSpace();
    const other = await newSpace();
    const account = await createAccount(owner, []);
    await appliedWithGbp(owner, account);
    const updated = await call(owner, "POST", `/v1/accounts/${account}/balance`, {
      balance: { amount: "40.00", currency: "GBP" },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    await work(owner.householdId);
    const rollback = createImportedAccountRollback(db.databases.for("accounts"), accountsServices);
    const asked = [
      { accountId: account, currency: "EUR" },
      { accountId: account, currency: "GBP" },
    ];
    expect([...(await rollback.walletsKept(owner.householdId, asked))].sort()).toEqual([
      `${account.toLowerCase()}/EUR`,
      `${account.toLowerCase()}/GBP`,
    ]);
    expect([...(await rollback.walletsKept(other.householdId, asked))]).toEqual([]);
  });

  it("IMP-16@main-flows FR 3: the person set a GBP opening balance after the import — a non-zero balance is another record, so the cancel keeps the wallet", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    // «Залишок на сьогодні» is offered for an account made from a file (FIN-01@main-flows FR 2): one an earlier import made.
    await db.owner.query(
      `UPDATE accounts.accounts SET source = 'import' WHERE household_id = $1 AND id = $2`,
      [space.householdId, account],
    );
    const batchId = await appliedWithGbp(space, account);
    const set = await call(space, "POST", `/v1/accounts/${account}/opening-balance`, {
      balance: { amount: "40.00", currency: "GBP" },
    });
    expect(set.statusCode, set.body).toBe(200);
    await work(space.householdId);
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts.walletsRemoved).toBeUndefined();
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
  });

  it("IMP-16@main-flows FR 3: the person added a GBP record «Очікує» (not in the journal yet) after the import — it is another record, so the cancel keeps the wallet and the record", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batchId = await appliedWithGbp(space, account);
    const pending = await call(space, "POST", "/v1/transactions", {
      accountId: account,
      amount: { amount: "-10.00", currency: "GBP" },
      date: "2026-03-20",
      counterparty: "Синтетичний паб",
      status: "pending",
    });
    expect(pending.statusCode, pending.body).toBe(201);
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts.walletsRemoved).toBeUndefined();
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "GBP"]);
    expect(await liveGbp(space.householdId, account)).toEqual(["-10"]);
  });
});

describe("IMP-16@main-flows FR 3 (sec1809): the restore makes no wallet the cancelled batch did not record", () => {
  it("IMP-16@main-flows FR 3, IMP-16@poc FR 7: a multi-currency account whose GBP wallet the cancelled batch did not add (it existed) and the person removed — the restore leaves no GBP wallet without a record of the later batch", async () => {
    const space = await newSpace();
    // EUR, GBP and USD before any import: the first batch's GBP rows add nothing (no record).
    const account = await createAccount(space, ["GBP", "USD"]);
    const first = await parsedBatch(space, account, text(FILE_ROWS));
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    expect(await addedRows(space.householdId, first.batchId)).toEqual([]);
    const later = await parsedBatch(
      space,
      account,
      text([
        HEADER,
        "18.03.2026;-7.50;GBP;92.50;Pub Test",
        "19.03.2026;-2.25;GBP;90.25;Pub Test Two",
        "21.03.2026;-3.00;EUR;87.25;Каса Тест Два",
      ]),
    );
    expect((await apply(space, later.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    const res = await cancel(space, first.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const rollback = createImportedAccountRollback(db.databases.for("accounts"), accountsServices);
    expect(
      await rollback.removeImportedWallet(space.householdId, space.accountId, account, "GBP"),
    ).toMatchObject({ kind: "removed" });
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "USD"]);
    await work(space.householdId);
    const now = (await wallets(space.householdId, account)).map((w) => w.currency);
    const recorded = (await addedRows(space.householdId, later.batchId)).map((r) => r.currency);
    // Every wallet the restore made is one the cancelled batch recorded, and is recorded under the later batch.
    expect(now.filter((c) => c === "GBP" && !recorded.includes("GBP"))).toEqual([]);
    expect(now).toEqual(["EUR", "USD"]);
  });
});

describe("IMP-16@main-flows FR 3 (sec1809, round 2): the restore grows an account only by the currency the record names", () => {
  it("IMP-16@main-flows FR 3, IMP-16@poc FR 7: the cancelled batch added GBP to an EUR/USD account; the person removed the USD wallet too — the restore, refused for USD, leaves no wallet without a record of the later batch (neither USD nor GBP)", async () => {
    const space = await newSpace();
    const account = await createAccount(space, ["USD"]);
    // A multi-currency account takes a new currency without a decision; the batch records the GBP wallet it made.
    const first = await parsedBatch(
      space,
      account,
      text([...FILE_ROWS, "20.03.2026;-4.00;USD;86.25;Shop Test"]),
    );
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    expect((await addedRows(space.householdId, first.batchId)).map((r) => r.currency)).toEqual(["GBP"]);
    const later = await parsedBatch(
      space,
      account,
      text([
        HEADER,
        "18.03.2026;-7.50;GBP;92.50;Pub Test",
        "20.03.2026;-4.00;USD;86.25;Shop Test",
        "21.03.2026;-3.00;EUR;87.25;Каса Тест Два",
      ]),
    );
    expect((await apply(space, later.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    expect((await cancel(space, first.batchId)).statusCode).toBe(200);
    const rollback = createImportedAccountRollback(db.databases.for("accounts"), accountsServices);
    for (const currency of ["GBP", "USD"])
      expect(
        await rollback.removeImportedWallet(space.householdId, space.accountId, account, currency),
      ).toMatchObject({ kind: "removed" });
    await work(space.householdId);
    const now = (await wallets(space.householdId, account)).map((w) => w.currency);
    const recorded = (await addedRows(space.householdId, later.batchId)).map((r) => r.currency);
    expect(now.filter((c) => c !== "EUR" && !recorded.includes(c))).toEqual([]);
    expect(now).not.toContain("USD");
  });
});
