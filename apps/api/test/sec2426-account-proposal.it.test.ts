import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  createAccountCandidates,
  createAccountDirectory,
  createAccountsServices,
  createAccountsWorkerQueue,
  createImportedAccountRollback,
  createWalletProvisioner,
  createFileAccountCreation,
  type AccountsServices,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import {
  createAccountOperations,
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
import { OPERATION_ACCOUNTS_MAX, OPERATION_ROWS_MAX } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-08@main-flows FR 7: the existing account a row of «Рахунки» is offered, with its reasons, through the real API,
 * the real parse worker, accounts and transactions on a real PostgreSQL. Every bank, name and amount is synthetic; the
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
let ledger: Ledger;
let accountsServices: AccountsServices;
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
  as: { role?: "editor" | "viewer"; scoped?: boolean } = {},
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

async function batchWith(space: Space, parts: readonly Buffer[]) {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    ...parts.map((bytes, i) =>
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="part-${i}.csv"\r\nContent-Type: text/csv\r\n\r\n`,
        ),
        bytes,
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
            candidates: createAccountCandidates(db.databases.for("accounts")),
            operations: createAccountOperations(db.databases.for("transactions")),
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
            wallets: createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID }),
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
  const wallets = createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID });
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
            candidates: createAccountCandidates(db.databases.for("accounts")),
            reparse: createImportParsePorts({
              files,
              keys,
              recipes: createImportRecipesReader(db.databases.for("import-recipes")),
              accounts: directory,
              candidates: createAccountCandidates(db.databases.for("accounts")),
              operations: createAccountOperations(db.databases.for("transactions")),
              parser: isolatedStatementParser(),
            }),
          },
          history: { keys, accounts: directory },
          apply: {
            accounts: createFileAccountCreation(db.databases.for("accounts"), accounts),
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

const statement = (bank: string, rows: readonly string[]) =>
  text([`Банк;${bank}`, "Дата;Сума;Валюта;Залишок;Опис", ...rows]);
const BANK = "Приклад Банк";
/** Six operations of one account: opening 100.00, closing 79.00 on 10 January. */
const JANUARY = [
  "05.01.2026;-1.00;EUR;99.00;Ринок",
  "06.01.2026;-2.00;EUR;97.00;Аптека",
  "07.01.2026;-3.00;EUR;94.00;Кава",
  "08.01.2026;-4.00;EUR;90.00;Хліб",
  "09.01.2026;-5.00;EUR;85.00;Сир",
  "10.01.2026;-6.00;EUR;79.00;Квиток",
];
/** Starts where JANUARY ends; none of its operations is in JANUARY. */
const AFTER = ["20.01.2026;-9.00;EUR;70.00;Книга", "21.01.2026;-1.50;EUR;68.50;Пошта"];

const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);

async function parsed(space: Space, parts: readonly Buffer[]) {
  const batch = await batchWith(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

interface Proposed {
  accountId: string;
  sure: boolean;
  reasons: { kind: string; matched?: number; checked?: number; date?: string }[];
}
async function rowsOfStep(space: Space, batchId: string) {
  const res = await call(space, "GET", `/v1/import/batches/${batchId}/accounts`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().accounts as { parts: { fileId: string }[]; proposed: Proposed | null }[];
}
const proposedFor = async (space: Space, file: Buffer) => {
  const { batchId } = await parsed(space, [file]);
  return (await rowsOfStep(space, batchId)).map((r) => r.proposed);
};

async function accountIds(householdId: string): Promise<string[]> {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM accounts.accounts WHERE household_id = $1`,
    [householdId],
  );
  return rows.map((r) => r.id);
}

/** Imports the file into a new account and returns its id. */
async function imported(space: Space, file: Buffer, closing: string, name: string): Promise<string> {
  const before = new Set(await accountIds(space.householdId));
  const { batchId, fileIds } = await parsed(space, [file]);
  const decided = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, {
    decisions: [
      {
        kind: "file-account",
        fileId: fileIds[0],
        account: "own",
        action: "create",
        name,
        balances: [{ currency: "EUR", amount: closing }],
      },
    ],
  });
  expect(decided.statusCode, decided.body).toBe(200);
  const done = await apply(space, batchId);
  expect(done.statusCode, done.body).toBe(200);
  await work(space.householdId);
  const made = (await accountIds(space.householdId)).filter((id) => !before.has(id));
  expect(made).toHaveLength(1);
  return made[0]!;
}

const uuid = () => randomUUID();
const ops = (n: number, amount = (i: number) => `-${i + 1}.00`) =>
  Array.from({ length: n }, (_, i) => ({ date: "2026-01-05", amount: amount(i), currency: "EUR" }));

async function put(
  householdId: string,
  account: string,
  rows: {
    amount: string;
    currency?: string;
    date?: string;
    source?: "manual" | "imported";
    rolledBack?: boolean;
  }[],
): Promise<void> {
  for (const r of rows)
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, description, source, import_batch_id,
          rolled_back_at)
       VALUES ($1, gen_random_uuid(), $2, $2, $3::numeric, $4, $5::date, 'Синтетика', $6,
               CASE WHEN $6 = 'imported' THEN gen_random_uuid() END, CASE WHEN $7::boolean THEN now() END)`,
      [
        householdId,
        account,
        r.amount,
        r.currency ?? "EUR",
        r.date ?? "2026-01-05",
        r.source ?? "imported",
        r.rolledBack ?? false,
      ],
    );
}

describe("sec2426: what the proposal may read and tell", () => {
  const lookup = () => createAccountOperations(db.databases.for("transactions"));

  it("the read returns only this space's rows, even for an account id of another space", async () => {
    const [mine, theirs] = [await newSpace(), await newSpace()];
    const account = uuid();
    await put(theirs.householdId, account, [{ amount: "-1.00" }, { amount: "-2.00" }]);
    expect(await lookup().matches(mine.householdId, [account], ops(2))).toEqual([]);
    expect(await lookup().matches(theirs.householdId, [account], ops(2))).toEqual([
      { accountId: account, from: "2026-01-05", to: "2026-01-05", held: [0, 1] },
    ]);
  });

  it("a rolled-back row, another sign, currency or date is not held; nor does a rolled-back row give the period", async () => {
    const { householdId } = await newSpace();
    const [a, gone] = [uuid(), uuid()];
    await put(householdId, a, [
      { amount: "1.00" },
      { amount: "-2.00", currency: "USD" },
      { amount: "-3.00", date: "2026-01-06" },
      { amount: "-4.00", rolledBack: true },
      { amount: "-5.00" },
    ]);
    await put(householdId, gone, [{ amount: "-1.00", rolledBack: true, date: "2025-01-01" }]);
    expect(await lookup().matches(householdId, [a, gone], ops(5))).toEqual([
      { accountId: a, from: "2026-01-05", to: "2026-01-06", held: [4] },
    ]);
  });

  it("a manual duplicate merged into the bank's row is not held a second time, nor widens the period", async () => {
    const { householdId } = await newSpace();
    const [a, kept, dup] = [uuid(), uuid(), uuid()];
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, description, source, import_batch_id,
          merged_into)
       VALUES ($1, $2, $4, $4, -1.00, 'EUR', DATE '2026-01-05', 'Синтетика', 'imported', gen_random_uuid(), NULL),
              ($1, $3, $4, $4, -2.00, 'EUR', DATE '2026-01-02', 'Синтетика', 'manual', NULL, $2)`,
      [householdId, kept, dup, a],
    );
    const asked = [
      { date: "2026-01-05", amount: "-1", currency: "EUR" },
      { date: "2026-01-02", amount: "-2", currency: "EUR" },
    ];
    expect(await lookup().matches(householdId, [a], asked)).toEqual([
      { accountId: a, from: "2026-01-05", to: "2026-01-05", held: [0] },
    ]);
  });

  it("over the bound of accounts or operations nothing is read", async () => {
    const { householdId } = await newSpace();
    const a = uuid();
    await put(householdId, a, [{ amount: "-1.00" }]);
    const others = Array.from({ length: OPERATION_ACCOUNTS_MAX }, uuid);
    expect(await lookup().matches(householdId, [a, ...others], ops(1))).toEqual([]);
    expect(await lookup().matches(householdId, [a, ...others.slice(1)], ops(1))).toHaveLength(1);
    expect(await lookup().matches(householdId, [a], ops(OPERATION_ROWS_MAX + 1))).toEqual([]);
    expect(await lookup().matches(householdId, [a], ops(OPERATION_ROWS_MAX))).toHaveLength(1);
  });

  it("a scoped member and another space get «not found» for the step, with nothing of the proposal", async () => {
    const space = await newSpace();
    const account = await imported(space, statement(BANK, JANUARY), "79.00", "Основний");
    const { batchId } = await parsed(space, [statement(BANK, JANUARY)]);
    const url = `/v1/import/batches/${batchId}/accounts`;
    expect((await call(space, "GET", url)).body).toContain(account);
    for (const role of ["editor", "viewer"] as const) {
      const scoped = await call(space, "GET", url, undefined, { role, scoped: true });
      expect(scoped.statusCode).toBe(404);
      expect(leakText(scoped.body)).not.toContain(account);
    }
    expect((await call(await newSpace(), "GET", url)).statusCode).toBe(404);
  });

  it("an account removed or merged after the parse is not named any more by the kept evidence", async () => {
    const space = await newSpace();
    const account = await imported(space, statement(BANK, JANUARY), "79.00", "Основний");
    const other = await imported(space, statement("Інший Банк", AFTER), "68.50", "Другий");
    const { batchId } = await parsed(space, [statement(BANK, JANUARY)]);
    expect((await rowsOfStep(space, batchId))[0]!.proposed?.accountId).toBe(account);
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = '2026-11-20', merged_into = $2 WHERE id = $1`,
      [account, other],
    );
    expect((await rowsOfStep(space, batchId))[0]!.proposed?.accountId).not.toBe(account);
  });

  it("the end of a statement only in a draft (not applied) is no evidence: its date is not told", async () => {
    const space = await newSpace();
    await imported(space, statement(BANK, JANUARY), "79.00", "Основний");
    const february = ["01.02.2026;-9.00;EUR;70.00;Книга", "02.02.2026;-1.50;EUR;68.50;Пошта"];
    await parsed(space, [statement(BANK, february)]);
    const next = ["10.02.2026;-0.50;EUR;68.00;Чай", "11.02.2026;-1.25;EUR;66.75;Сік"];
    expect(await proposedFor(space, statement("Третій Банк", next))).toEqual([null]);
  });
});
