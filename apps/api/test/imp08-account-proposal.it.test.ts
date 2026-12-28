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
  createSheetFingerprintAccounts,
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
import { createBatchBeside } from "./legacy-batches.ts";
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
            sheetAccounts: createSheetFingerprintAccounts(db.databases.for("transactions")),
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

describe("IMP-08@main-flows FR 7: the existing account a row is offered, and why", () => {
  it("IMP-08@main-flows AC57: five or more operations already in one account make it the sure proposal, with the counts; nothing of an amount or a text is kept", async () => {
    const space = await newSpace();
    const account = await imported(space, statement(BANK, JANUARY), "79.00", "Основний");
    const { batchId, fileIds } = await parsed(space, [statement(BANK, JANUARY)]);
    const [row] = await rowsOfStep(space, batchId);
    expect(row!.proposed).toMatchObject({ accountId: account, sure: true });
    expect(row!.proposed!.reasons).toContainEqual({ kind: "operations", matched: 6, checked: 6 });
    const { rows } = await db.owner.query<{ evidence: unknown }>(
      `SELECT checks -> 'accountEvidence' AS evidence FROM import_sessions.file_checks WHERE batch_file_id = $1`,
      [fileIds[0]],
    );
    expect(rows[0]!.evidence).toEqual([
      { key: "own", accountId: account, kind: "operations", matched: 6, checked: 6 },
    ]);
  });

  it("IMP-08@main-flows FR 7: a re-read of the file looks the operations up again, among the rows it reads now", async () => {
    const space = await newSpace();
    const account = await imported(space, statement(BANK, JANUARY), "79.00", "Основний");
    const { batchId, fileIds } = await parsed(space, [statement(BANK, JANUARY)]);
    const recipe = { schemaVersion: 1, file: { delimiter: ";" }, filters: { ignoreRows: ["Квиток"] } };
    const reread = await call(space, "POST", `/v1/import/batches/${batchId}/files/${fileIds[0]}/reparse`, {
      recipe,
      confirmed: true,
    });
    expect(reread.statusCode, reread.body).toBe(200);
    const [row] = await rowsOfStep(space, batchId);
    expect(row!.proposed!.accountId).toBe(account);
    expect(row!.proposed!.reasons).toContainEqual({ kind: "operations", matched: 5, checked: 5 });
  });

  it("IMP-08@main-flows AC58: the end of the last applied statement of an account the apply created equals the opening balance: alone it is a guess", async () => {
    const space = await newSpace();
    const account = await imported(space, statement(BANK, JANUARY), "79.00", "Основний");
    expect(await proposedFor(space, statement("Інший Банк", AFTER))).toEqual([
      { accountId: account, sure: false, reasons: [{ kind: "balance", date: "2026-01-10" }] },
    ]);
  });

  it("ENG-07@engine FR 12: a closing balance the person typed for the last statement proposes no account", async () => {
    const space = await newSpace();
    await imported(space, statement(BANK, JANUARY), "79.00", "Основний");
    const { rowCount } = await db.owner.query(
      `UPDATE import_sessions.file_checks SET checks = jsonb_set(checks, '{bounds,closingEntered}', 'true')
        WHERE household_id = $1`,
      [space.householdId],
    );
    expect(rowCount).toBe(1);
    expect(await proposedFor(space, statement("Інший Банк", AFTER))).toEqual([null]);
  });

  it("IMP-08@main-flows AC58: three matching operations are a guess and two are nothing", async () => {
    const space = await newSpace();
    const account = await imported(space, statement(BANK, JANUARY), "79.00", "Основний");
    const other = [
      "05.01.2026;-7.00;EUR;493.00;Ліки",
      "08.01.2026;-8.00;EUR;485.00;Фрукти",
      "09.01.2026;-9.50;EUR;475.50;Овочі",
    ];
    const rowsWith = (matching: number) => statement("Інший Банк", [...JANUARY.slice(0, matching), ...other]);
    expect(await proposedFor(space, rowsWith(3))).toEqual([
      { accountId: account, sure: false, reasons: [{ kind: "operations", matched: 3, checked: 6 }] },
    ]);
    expect(await proposedFor(space, rowsWith(2))).toEqual([null]);
  });

  it("IMP-08@main-flows AC59: two accounts holding the same operations give no proposal", async () => {
    const space = await newSpace();
    await imported(space, statement(BANK, JANUARY), "79.00", "Перший");
    // Another bank's name: a file of the first account's bank is bound to it and could make no account.
    await imported(space, statement("Інший Банк", JANUARY), "79.00", "Другий");
    expect(await proposedFor(space, statement(BANK, JANUARY))).toEqual([null]);
  });

  it("IMP-08@main-flows AC60: an account of another space takes no part, and a closed account is not offered", async () => {
    const theirs = await newSpace();
    await imported(theirs, statement(BANK, JANUARY), "79.00", "Чужий");
    const space = await newSpace();
    expect(await proposedFor(space, statement(BANK, JANUARY))).toEqual([null]);

    const account = await imported(space, statement(BANK, JANUARY), "79.00", "Мій");
    const { batchId } = await parsed(space, [statement(BANK, JANUARY)]);
    expect((await rowsOfStep(space, batchId))[0]!.proposed?.accountId).toBe(account);
    // Closed after the parse: what the checks keep is not offered any more.
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = '2026-11-20' WHERE id = $1`,
      [account],
    );
    expect((await rowsOfStep(space, batchId))[0]!.proposed).toBeNull();
    expect(await proposedFor(space, statement(BANK, JANUARY))).toEqual([null]);
  });

  it("IMP-08@main-flows FR 7, FR 21: the row of two files of one account is offered one account with the reasons of both", async () => {
    const space = await newSpace();
    const account = await imported(space, statement(BANK, JANUARY), "79.00", "Основний");
    const next = ["11.01.2026;-9.00;EUR;70.00;Книга", "12.01.2026;-1.50;EUR;68.50;Пошта"];
    const { batchId } = await parsed(space, [statement(BANK, JANUARY), statement(BANK, next)]);
    const rows = await rowsOfStep(space, batchId);
    expect(rows.map((r) => r.parts.length)).toEqual([2]);
    expect(rows[0]!.proposed).toMatchObject({ accountId: account, sure: true });
    expect(rows[0]!.proposed!.reasons.map((r) => r.kind).sort()).toEqual([
      "balance",
      "only-bank",
      "operations",
    ]);
  });

  /** Continues JANUARY (opening 79.00, closing 68.50), and MARCH continues it. */
  const FEBRUARY = ["11.01.2026;-9.00;EUR;70.00;Книга", "12.01.2026;-1.50;EUR;68.50;Пошта"];
  const MARCH = ["13.01.2026;-2.50;EUR;66.00;Кіно", "14.01.2026;-1.00;EUR;65.00;Вода"];
  const own = (fileId: string, more: Record<string, unknown>) => ({
    kind: "file-account",
    fileId,
    account: "own",
    ...more,
  });
  async function decideAndApply(space: Space, batchId: string, decisions: readonly unknown[]) {
    const decided = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
    expect(decided.statusCode, decided.body).toBe(200);
    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    await work(space.householdId);
  }
  const continues = { sure: false, reasons: [{ kind: "balance", date: "2026-01-12" }] };

  it("IMP-08@main-flows AC58: the last statement is also one put into the account by «Це мій наявний»", async () => {
    const space = await newSpace();
    const accountId = await imported(space, statement(BANK, JANUARY), "79.00", "Основний");
    const { batchId, fileIds } = await parsed(space, [statement("Інший Банк", FEBRUARY)]);
    await decideAndApply(space, batchId, [own(fileIds[0]!, { action: "existing", accountId })]);
    expect(await proposedFor(space, statement("Інший Банк", MARCH))).toEqual([{ accountId, ...continues }]);
  });

  it("IMP-08@main-flows AC58, FR 21: the last statement is the latest of the files joined into one new account", async () => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsed(space, [statement(BANK, JANUARY), statement(BANK, FEBRUARY)]);
    const [head, next] = fileIds as [string, string];
    const balances = [{ currency: "EUR", amount: "68.50" }];
    await decideAndApply(space, batchId, [
      own(head, { action: "create", name: "Основний", balances }),
      own(next, { action: "merge", intoFile: head }),
    ]);
    const [accountId] = await accountIds(space.householdId);
    expect(await proposedFor(space, statement("Інший Банк", MARCH))).toEqual([{ accountId, ...continues }]);
  });

  it("IMP-08@main-flows FR 7: another table with one equal row is not «already imported» for sure", async () => {
    const space = await newSpace();
    const table = (rows: readonly string[]) => text(["Дата;Сума;Валюта;Опис;Категорія", ...rows]);
    const fee = "31.01.2026;-10.00;EUR;Комісія;Банк";
    const first = table([
      "05.01.2026;-1.00;EUR;Ринок;Їжа",
      "06.01.2026;-2.00;EUR;Аптека;Ліки",
      "07.01.2026;-3.00;EUR;Кава;Їжа",
      fee,
    ]);
    const other = table([
      "08.01.2026;-14.00;EUR;Хліб;Їжа",
      "09.01.2026;-15.00;EUR;Сир;Їжа",
      "10.01.2026;-16.00;EUR;Квиток;Дорога",
      fee,
    ]);
    const accountId = await imported(space, first, "79.00", "Перша таблиця");
    expect(await proposedFor(space, other)).toEqual([
      { accountId, sure: false, reasons: [{ kind: "earlier-import" }] },
    ]);
    expect((await proposedFor(space, first))[0]).toMatchObject({ accountId, sure: true });
  });
});
