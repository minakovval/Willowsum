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
import { leakText } from "./leak-text.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-08@main-flows FR 21 (AC51, AC52, AC55): several statement files of one account over different periods make ONE
 * account at «Застосувати», through the real API, the real parse worker, accounts, transactions, ledger and duplicate
 * matching on a real PostgreSQL. Every bank, name and amount is synthetic; the clock is the test's.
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
            reparse: createImportParsePorts({
              files,
              keys,
              recipes: createImportRecipesReader(db.databases.for("import-recipes")),
              accounts: directory,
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

const statement = (rows: readonly string[]) =>
  text(["Банк;Приклад Банк", "Дата;Сума;Валюта;Залишок;Опис", ...rows]);
/** The last day of the first file, which the second file prints again: two payments that are really identical. */
const BORDER = ["31.01.2026;-5.25;EUR;84.65;Кава", "31.01.2026;-5.25;EUR;79.40;Кава"];
const JAN = statement(["10.01.2026;-10.10;EUR;89.90;Ринок", ...BORDER]);
const FEB = statement([...BORDER, "15.02.2026;-20.15;EUR;59.25;Аптека"]);
const MAR = statement(["01.03.2026;40.30;EUR;99.55;Повернення", "02.03.2026;-1.01;EUR;98.54;Хліб"]);

const decide = (space: Space, batchId: string, decisions: readonly unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);
const own = (fileId: string, more: object) => ({ kind: "file-account", fileId, account: "own", ...more });
const into = (fileId: string, intoFile: string) => own(fileId, { action: "merge", intoFile });
const create = (fileId: string, name: string) =>
  own(fileId, { action: "create", name, balances: [{ currency: "EUR", amount: "98.54" }] });

interface Row {
  parts: { fileId: string }[];
  decision: string | null;
  rowCount: number | null;
  period: { from: string; to: string } | null;
  suggestedBalance: { amount: string; date: string } | null;
  suggestedName: string | null;
  joined: { status: string; reasons: string[] } | null;
  offer: { fileIds: string[]; reasons: string[] } | null;
}
async function rowsOfStep(space: Space, batchId: string): Promise<Row[]> {
  const res = await call(space, "GET", `/v1/import/batches/${batchId}/accounts`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().accounts as Row[];
}

async function parsed(space: Space, parts: readonly Buffer[]) {
  const batch = await batchWith(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

/** The two files of the re-read and removal tests: proven as one, with the balances meeting at 79.90. */
const FIRST = statement(["10.01.2026;-10.10;EUR;89.90;Ринок", "20.01.2026;-10.00;EUR;79.90;Аптека"]);
const SECOND = statement(["05.02.2026;-1.00;EUR;78.90;Хліб", "06.02.2026;-1.00;EUR;77.90;Сир"]);

function reread(space: Space, batchId: string, fileId: string, ignored: string) {
  const recipe = { schemaVersion: 1, file: { delimiter: ";" }, filters: { ignoreRows: [ignored] } };
  return call(space, "POST", `/v1/import/batches/${batchId}/files/${fileId}/reparse`, {
    recipe,
    confirmed: true,
  });
}

/** The account currency recorded for each file, in the order given. */
async function currenciesOf(fileIds: readonly string[]) {
  const { rows } = await db.owner.query<{ batch_file_id: string; account_currency: string | null }>(
    `SELECT batch_file_id, account_currency FROM import_sessions.file_checks WHERE batch_file_id = ANY($1)`,
    [fileIds],
  );
  return fileIds.map((id) => rows.find((r) => r.batch_file_id === id)?.account_currency);
}

async function uploaded(space: Space) {
  const batch = await parsed(space, [MAR, JAN, FEB]);
  const [mar, jan, feb] = batch.fileIds as [string, string, string];
  return { batchId: batch.batchId, mar, jan, feb };
}

/** IMP-16@poc FR 7: a cancel queues a job only when a later batch skipped rows of the cancelled one — none here. */
async function restoreJobs(householdId: string) {
  const { rows } = await db.owner.query<{ state: string; last_error: string | null }>(
    `SELECT state, last_error FROM import_sessions.jobs
      WHERE household_id = $1 AND name = 'import-sessions.restore-skipped'`,
    [householdId],
  );
  return rows;
}
async function accountsOfSpace(householdId: string) {
  const { rows } = await db.owner.query<{ id: string; name: string }>(
    `SELECT id, name FROM accounts.accounts WHERE household_id = $1 ORDER BY name`,
    [householdId],
  );
  return rows;
}
async function written(householdId: string) {
  const { rows } = await db.owner.query<{ account_id: string; amount: string }>(
    `SELECT account_id, trim_scale(amount)::text AS amount FROM transactions.transactions
      WHERE household_id = $1 AND rolled_back_at IS NULL ORDER BY occurred_on, amount`,
    [householdId],
  );
  return rows;
}

describe("IMP-08@main-flows FR 21: files of one account over different periods", () => {
  it("IMP-08@main-flows AC51, AC52: three files are one proven row; one account is made, the border day is written once, two identical payments stay two, the balance is the last file's closing; the cancel removes the account", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const [row, ...rest] = await rowsOfStep(space, batchId);
    expect(rest).toEqual([]);
    expect(row!.parts.map((p) => p.fileId)).toEqual([jan, feb, mar]);
    expect(row).toMatchObject({
      decision: null,
      // The files' rows summed (3 + 3 + 2) less the two of the border day that two files print: counted once.
      rowCount: 6,
      period: { from: "2026-01-10", to: "2026-03-02" },
      suggestedBalance: { amount: "98.54", date: "2026-03-02" },
      suggestedName: "Приклад Банк EUR",
      joined: { status: "proven", reasons: [] },
    });

    const decided = await decide(space, batchId, [
      create(jan, "Приклад EUR"),
      into(feb, jan),
      into(mar, jan),
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
    expect((await rowsOfStep(space, batchId)).map((r) => [r.parts.length, r.decision])).toEqual([
      [3, "create"],
    ]);

    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    await work(space.householdId);
    const made = await accountsOfSpace(space.householdId);
    expect(made.map((a) => a.name)).toEqual(["Приклад EUR"]);
    const rows = await written(space.householdId);
    expect(rows.map((r) => r.amount)).toEqual(["-10.1", "-5.25", "-5.25", "-20.15", "40.3", "-1.01"]);
    expect(new Set(rows.map((r) => r.account_id))).toEqual(new Set([made[0]!.id]));
    const shown = await call(space, "GET", `/v1/accounts/${made[0]!.id}`);
    expect(shown.json().currencies).toMatchObject([{ currency: "EUR", balance: { amount: "98.54" } }]);

    const cancelled = await call(space, "POST", `/v1/import/batches/${batchId}/rollback`, {});
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    await work(space.householdId);
    expect(await written(space.householdId)).toEqual([]);
    expect(await restoreJobs(space.householdId)).toEqual([]);
    expect(cancelled.json().rollback.counts).toMatchObject({ rolledBack: 6, accountsRemoved: 1 });
    const after = await call(space, "GET", `/v1/accounts/${made[0]!.id}`);
    expect(after.json()).toMatchObject({ state: "closed" });
  });

  it("IMP-08@main-flows FR 6: each file's row of its own counts its operations from the recorded checks", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const decided = await decide(space, batchId, [
      create(jan, "Перший"),
      create(feb, "Другий"),
      create(mar, "Третій"),
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    expect((await rowsOfStep(space, batchId)).map((r) => [r.parts[0]!.fileId, r.rowCount])).toEqual([
      [mar, 2],
      [jan, 3],
      [feb, 3],
    ]);
  });

  it("IMP-08@main-flows AC52: two copies of a one-day statement are one proven row; each operation is written once and the balance is right to the cent", async () => {
    const space = await newSpace();
    const day = statement(BORDER);
    const { batchId, fileIds } = await parsed(space, [day, day]);
    const [row, ...rest] = await rowsOfStep(space, batchId);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      suggestedBalance: { amount: "79.40", date: "2026-01-31" },
      joined: { status: "proven", reasons: [] },
    });
    const [head, copy] = row!.parts.map((p) => p.fileId) as [string, string];
    expect([head, copy].sort()).toEqual([...fileIds].sort());
    const decided = await decide(space, batchId, [
      own(head, {
        action: "create",
        name: "Один день",
        balances: [{ currency: "EUR", amount: row!.suggestedBalance!.amount }],
      }),
      into(copy, head),
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    await work(space.householdId);
    const made = await accountsOfSpace(space.householdId);
    expect(made).toHaveLength(1);
    expect((await written(space.householdId)).map((r) => r.amount)).toEqual(["-5.25", "-5.25"]);
    const shown = await call(space, "GET", `/v1/accounts/${made[0]!.id}`);
    expect(shown.json().currencies).toMatchObject([{ currency: "EUR", balance: { amount: "79.4" } }]);
  });

  it("IMP-08@main-flows AC55: «Розділити» — a decision of its own for each file makes an account for each", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const decided = await decide(space, batchId, [
      create(jan, "Перший"),
      create(feb, "Другий"),
      create(mar, "Третій"),
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    expect((await rowsOfStep(space, batchId)).map((r) => r.parts.length)).toEqual([1, 1, 1]);
    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(await accountsOfSpace(space.householdId)).toHaveLength(3);
    await work(space.householdId);
    // The cancel of files with their own «create» runs as before (no later batch skipped their rows).
    const cancelled = await call(space, "POST", `/v1/import/batches/${batchId}/rollback`, {});
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    await work(space.householdId);
    expect(await written(space.householdId)).toEqual([]);
    expect(await restoreJobs(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 21: a file of another space or batch is unknown in `intoFile`; chains are refused; a skipped target leaves the merged file undecided", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const mine = await uploaded(space);
    const second = await uploaded(space);
    const theirs = await uploaded(other);
    // Another space's file, another batch's file and an id of nothing: one answer, so none tells which exists.
    const answers: unknown[] = [];
    for (const foreign of [theirs.jan, second.jan, randomUUID()]) {
      const res = await decide(space, mine.batchId, [into(mine.feb, foreign)]);
      expect(res.statusCode, res.body).toBe(422);
      const { code, title, errors } = res.json() as Record<string, unknown>;
      expect(leakText(res.body)).not.toContain(foreign);
      answers.push({ code, title, errors });
    }
    expect(answers[0]).toMatchObject({ errors: [{ path: "decisions[0]", issue: "UNKNOWN_FILE" }] });
    expect(answers).toEqual([answers[0], answers[0], answers[0]]);
    expect((await decide(other, mine.batchId, [into(mine.feb, mine.jan)])).statusCode).toBe(404);
    const chain = await decide(space, mine.batchId, [into(mine.feb, mine.jan), into(mine.mar, mine.feb)]);
    expect(chain.statusCode, chain.body).toBe(422);

    const skipped = await decide(space, mine.batchId, [
      own(mine.jan, { action: "skip" }),
      into(mine.feb, mine.jan),
      into(mine.mar, mine.jan),
    ]);
    expect(skipped.statusCode, skipped.body).toBe(200);
    const done = await apply(space, mine.batchId);
    expect(done.statusCode, done.body).toBe(409);
    expect(await written(space.householdId)).toEqual([]);
  });

  it.each([
    ["the file put into it", 1, "Хліб"],
    ["the target", 0, "Аптека"],
  ])(
    "IMP-08@main-flows FR 21: files joined as proven are not kept together silently once a re-read of %s breaks the balances",
    async (_, which, ignored) => {
      const space = await newSpace();
      const { batchId, fileIds } = await parsed(space, [FIRST, SECOND]);
      const [head, next] = fileIds as [string, string];
      expect(await rowsOfStep(space, batchId)).toMatchObject([{ joined: { status: "proven" } }]);
      const saved = await decide(space, batchId, [create(head, "Один"), into(next, head)]);
      expect(saved.statusCode, saved.body).toBe(200);
      const again = await reread(space, batchId, fileIds[which]!, ignored);
      expect(again.statusCode, again.body).toBe(200);
      expect((await rowsOfStep(space, batchId)).map((r) => [r.parts.length, r.decision])).toEqual([
        [1, "create"],
        [1, null],
      ]);
      expect((await apply(space, batchId)).statusCode).toBe(409);
      expect(await written(space.householdId)).toEqual([]);
    },
  );

  it("IMP-08@main-flows FR 21: files the person joined from an offer stay joined after a re-read", async () => {
    const space = await newSpace();
    const apart = statement(["05.02.2026;-1.00;EUR;50.00;Хліб", "06.02.2026;-1.00;EUR;49.00;Сир"]);
    const { batchId, fileIds } = await parsed(space, [FIRST, apart]);
    const [head, next] = fileIds as [string, string];
    expect((await rowsOfStep(space, batchId)).map((r) => r.joined)).toEqual([null, null]);
    const saved = await decide(space, batchId, [create(head, "Один"), into(next, head)]);
    expect(saved.statusCode, saved.body).toBe(200);
    const again = await reread(space, batchId, next, "Хліб");
    expect(again.statusCode, again.body).toBe(200);
    expect((await rowsOfStep(space, batchId)).map((r) => [r.parts.length, r.decision])).toEqual([
      [2, "create"],
    ]);
  });

  it("IMP-08@main-flows FR 21: the batch's own decisions stay when a re-read takes the joined files apart", async () => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsed(space, [FIRST, SECOND]);
    const [head, next] = fileIds as [string, string];
    const saved = await decide(space, batchId, [
      create(head, "Один"),
      into(next, head),
      { kind: "group", fileId: null, group: "review", action: "accept" },
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    const again = await reread(space, batchId, next, "Хліб");
    expect(again.statusCode, again.body).toBe(200);
    const { rows } = await db.owner.query<{ slot: string }>(
      `SELECT slot FROM import_sessions.decisions WHERE batch_id = $1 AND batch_file_id IS NULL`,
      [batchId],
    );
    expect(rows).toHaveLength(1);
    expect((await rowsOfStep(space, batchId)).map((r) => r.decision)).toEqual(["create", null]);
  });

  it("IMP-08@main-flows FR 21: the joined file keeps its currency when the same decisions are saved twice and when it is read again", async () => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsed(space, [FIRST, SECOND]);
    const [head, next] = fileIds as [string, string];
    const decisions = [create(head, "Один"), into(next, head)];
    for (let i = 0; i < 2; i++) {
      const saved = await decide(space, batchId, decisions);
      expect(saved.statusCode, saved.body).toBe(200);
      expect(await currenciesOf(fileIds)).toEqual(["EUR", "EUR"]);
    }
    const again = await reread(space, batchId, next, "Нема такого");
    expect(again.statusCode, again.body).toBe(200);
    expect(await currenciesOf(fileIds)).toEqual(["EUR", "EUR"]);
  });

  const CARD = "Дата;Опис;Сума;Валюта операції";
  const PLAIN = "Дата;Сума;Валюта;Опис";
  it.each([
    {
      title: "one currency",
      parts: [
        [CARD, "17.03.2026;Кава;-210.00;EUR", "18.03.2026;Сир;-320.00;EUR"],
        [CARD, "17.04.2026;Хліб;-45.00;USD", "18.04.2026;Чай;-55.00;USD"],
      ],
      chosen: { currency: "UAH", multiCurrency: false },
      made: "UAH",
      changed: 4,
      expected: ["UAH -320", "UAH -210", "UAH -55", "UAH -45"],
    },
    {
      title: "«у кількох валютах»",
      parts: [
        [PLAIN, "17.03.2026;-5.00;EUR;Кава", "18.03.2026;-6.00;EUR;Сир"],
        [PLAIN, "17.04.2026;-7.00;GBP;Хліб", "18.04.2026;-8.00;GBP;Чай"],
      ],
      chosen: { currency: null, multiCurrency: true },
      made: undefined,
      changed: 0,
      expected: ["EUR -6", "EUR -5", "GBP -8", "GBP -7"],
    },
  ])(
    "IMP-08@main-flows FR 7, FR 21: the currency chosen on the first file is the one of every file put into it — $title",
    async ({ parts, chosen, made, changed, expected }) => {
      const space = await newSpace();
      const { batchId, fileIds } = await parsed(
        space,
        parts.map((lines) => text(lines)),
      );
      const [head, next] = fileIds as [string, string];
      const joined = await decide(space, batchId, [
        own(head, { action: "create", name: "Один", currency: made ?? "EUR" }),
        into(next, head),
        ...fileIds.map((fileId) => ({ kind: "flag", fileId, code: "balance-not-checked" })),
      ]);
      expect(joined.statusCode, joined.body).toBe(200);
      const choice = { fileId: head, account: "own", ...chosen };
      const shown = await call(
        space,
        "POST",
        `/v1/import/batches/${batchId}/account-currency/preview`,
        choice,
      );
      expect(shown.statusCode, shown.body).toBe(200);
      expect(shown.json()).toMatchObject({ rowsChanged: changed, rowsToAsk: 0 });
      const saved = await decide(space, batchId, [{ kind: "account-currency", ...choice }]);
      expect(saved.statusCode, saved.body).toBe(200);
      const done = await apply(space, batchId);
      expect(done.statusCode, done.body).toBe(200);
      await work(space.householdId);
      const { rows } = await db.owner.query<{ row: string; account_id: string }>(
        `SELECT currency || ' ' || trim_scale(amount)::text AS row, account_id FROM transactions.transactions
          WHERE household_id = $1`,
        [space.householdId],
      );
      expect(rows.map((r) => r.row).sort()).toEqual([...expected].sort());
      expect(new Set(rows.map((r) => r.account_id)).size).toBe(1);
    },
  );

  it("IMP-08@main-flows FR 7, FR 21: the re-parse comparison reads a joined file under the choice made on its target", async () => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsed(space, [
      text([CARD, "17.03.2026;Кава;-210.00;EUR", "18.03.2026;Сир;-320.00;EUR"]),
      text([CARD, "17.04.2026;Хліб;-45.00;USD", "18.04.2026;Чай;-55.00;USD", "19.04.2026;Сік;-65.00;USD"]),
    ]);
    const [head, next] = fileIds as [string, string];
    const saved = await decide(space, batchId, [
      own(head, { action: "create", name: "Один", currency: "UAH" }),
      into(next, head),
      { kind: "account-currency", fileId: head, account: "own", currency: "UAH", multiCurrency: false },
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    const preview = (fileId: string, ignored: string) =>
      call(space, "POST", `/v1/import/batches/${batchId}/files/${fileId}/reparse/preview`, {
        recipe: { schemaVersion: 1, file: { delimiter: ";" }, filters: { ignoreRows: [ignored] } },
      });
    for (const fileId of [head, next]) {
      const same = await preview(fileId, "Нема такого");
      expect(same.statusCode, same.body).toBe(200);
      expect(same.json()).toMatchObject({ changed: 0, added: 0, removed: 0, changes: [] });
    }
    const less = await preview(next, "Сік");
    expect(less.statusCode, less.body).toBe(200);
    expect(less.json()).toMatchObject({
      changed: 0,
      removed: 1,
      changes: [{ change: "removed", before: { amount: "-65.00", currency: "UAH" }, after: null }],
    });
  });

  it("IMP-08@main-flows AC46, FR 21: the balance check of the preview covers every file put into the first one and no other file", async () => {
    const space = await newSpace();
    const other = text([CARD, "17.05.2026;Кава;-1.00;EUR", "18.05.2026;Сир;-2.00;EUR"]);
    const broken = statement(["05.02.2026;-1.00;EUR;78.90;Хліб", "06.02.2026;-1.00;EUR;70.00;Сир"]);
    const checkOf = async (batchId: string, fileId: string, currency = "EUR") => {
      const url = `/v1/import/batches/${batchId}/account-currency/preview`;
      const body = { fileId, account: "own", currency, multiCurrency: false };
      const res = await call(space, "POST", url, body);
      expect(res.statusCode, res.body).toBe(200);
      return res.json().balanceCheck as string;
    };
    for (const [second, expected] of [
      [SECOND, "matches"],
      [broken, "differs"],
    ] as const) {
      const { batchId, fileIds } = await parsed(space, [FIRST, second, other]);
      const [head, next] = fileIds as [string, string];
      const saved = await decide(space, batchId, [create(head, "Один"), into(next, head)]);
      expect(saved.statusCode, saved.body).toBe(200);
      expect(await checkOf(batchId, head)).toBe(expected);
      // The step asks for every file of the row: the file put into the first one tells its own balance.
      expect(await checkOf(batchId, next)).toBe(expected);
      // Every row would become a question: no file's balance agrees with that choice.
      expect(await checkOf(batchId, head, "UAH")).toBe("differs");
      expect(await checkOf(batchId, next, "UAH")).toBe("differs");
    }
  });

  it("IMP-08@main-flows AC46, FR 21: the preview of each file of a joined row says that the balance meets, and each row is counted once", async () => {
    const space = await newSpace();
    const head = "Дата;Опис;Сума;Валюта операції;Залишок";
    const { batchId, fileIds } = await parsed(space, [
      text([head, "10.01.2026;Ринок;-10.00;EUR;90.00", "31.01.2026;Кава;-5.00;EUR;85.00"]),
      text([head, "05.02.2026;Хліб;-20.00;EUR;65.00", "28.02.2026;Сир;-1.00;USD;64.00"]),
    ]);
    const [first, next] = fileIds as [string, string];
    const saved = await decide(space, batchId, [
      own(first, { action: "create", name: "Один", currency: "UAH" }),
      into(next, first),
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    const answers = [];
    for (const fileId of [first, next]) {
      const res = await call(space, "POST", `/v1/import/batches/${batchId}/account-currency/preview`, {
        fileId,
        account: "own",
        currency: "UAH",
        multiCurrency: false,
      });
      expect(res.statusCode, res.body).toBe(200);
      const { rowsChanged, rowsToAsk, balanceCheck } = res.json();
      answers.push([rowsChanged, rowsToAsk, balanceCheck]);
    }
    expect(answers).toEqual([
      [4, 0, "matches"],
      [0, 0, "matches"],
    ]);
  });

  // One upload for every file: the test app limits uploads.
  it("IMP-08@main-flows AC46: the preview's balance and counts say what «Перевірка» then shows, file by file", async () => {
    const space = await newSpace();
    const made = await call(space, "POST", "/v1/accounts", {
      kind: "current",
      name: "Наявний",
      balanceDate: "2026-01-01",
      balance: { amount: "0", currency: "EUR" },
    });
    expect(made.statusCode, made.body).toBe(201);
    const silent = ["Дата;Сума;Залишок;Опис", "17.03.2026;-5.00;95.00;Кава", "18.03.2026;-7.50;87.50;Сир"];
    const { batchId, fileIds } = await parsed(space, [
      text(["Дата;Сума;Залишок;Опис", "17.03.2026;-5,00 €;95,00;Кава", "18.03.2026;-7,50 €;87,50;Сир"]),
      text(silent),
      text([...silent, "19.03.2026;-1.00;86.50;Чай"]),
      text([
        "Дата;Сума;Валюта;Статус;Опис",
        "17.03.2026;-5.00;EUR;Невдала;Кава",
        "18.03.2026;-7.50;EUR;Виконано;Сир",
        "19.03.2026;-1.50;EUR;Виконано;Чай",
      ]),
      text([
        "Дата;Рахунок;Опис;Сума;Валюта;Залишок",
        "17.03.2026;Моно;Кава;-5.00;EUR;95.00",
        "17.03.2026;Готівка;Хліб;-1.00;EUR;49.00",
        "18.03.2026;Моно;Сир;-7.50;EUR;87.50",
        "18.03.2026;Готівка;Сік;-2.00;EUR;47.00",
      ]),
    ]);
    const [marked, bare, existing, refused, two] = fileIds as [string, string, string, string, string];
    const saved = await decide(space, batchId, [
      own(existing, { action: "existing", accountId: made.json().id }),
      own(two, { account: "a0", action: "create", name: "Один", currency: "EUR" }),
      own(two, { account: "a1", action: "merge", into: "a0" }),
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    const choice = (fileId: string, currency: string | null, account = "own") => ({
      fileId,
      account,
      currency,
      multiCurrency: currency === null,
    });
    const answers: unknown[] = [];
    for (const body of [
      choice(marked, "UAH"),
      choice(bare, "UAH"),
      choice(bare, null),
      choice(existing, "EUR"),
      choice(refused, "UAH"),
      choice(two, "EUR", "a0"),
      choice(two, "UAH", "a0"),
    ]) {
      const res = await call(space, "POST", `/v1/import/batches/${batchId}/account-currency/preview`, body);
      expect(res.statusCode, res.body).toBe(200);
      const { rowsChanged, rowsToAsk, examples, balanceCheck } = res.json();
      answers.push([rowsChanged, rowsToAsk, examples.length, balanceCheck]);
    }
    expect(answers).toEqual([
      [2, 2, 2, "differs"],
      [2, 0, 0, "matches"],
      [0, 2, 0, "differs"],
      [0, 0, 0, "matches"],
      // The operation the bank refused neither changes nor asks.
      [2, 2, 2, "unknown"],
      // Accounts put together are each checked against their own balance.
      [0, 0, 0, "matches"],
      [4, 4, 3, "differs"],
    ]);
    const chosen = await decide(space, batchId, [{ kind: "account-currency", ...choice(refused, "UAH") }]);
    expect(chosen.statusCode, chosen.body).toBe(200);
    const rows = await call(space, "GET", `/v1/import/batches/${batchId}/files/${refused}/review/rows`);
    const asked = (rows.json().items as { state: string }[]).filter((r) => r.state === "error");
    expect(asked).toHaveLength(2);
  });

  it("IMP-08@main-flows FR 7, FR 21: a file asked again after its target is removed is read under its own stored choice", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const chosen = (fileId: string, currency: string) => ({
      kind: "account-currency",
      fileId,
      account: "own",
      currency,
      multiCurrency: false,
    });
    const saved = await decide(space, batchId, [
      create(jan, "Один"),
      into(feb, jan),
      into(mar, jan),
      chosen(jan, "EUR"),
      chosen(feb, "UAH"),
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await rowsOfStep(space, batchId)).toMatchObject([{ currency: "EUR", currencyBasis: "chosen" }]);
    const removed = await call(space, "DELETE", `/v1/import/batches/${batchId}/files/${jan}`);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(await rowsOfStep(space, batchId)).toMatchObject([
      { decision: null, currency: "UAH", currencyBasis: "chosen", suggestedBalance: null },
    ]);
  });

  /** «Спробувати ще раз» on one file (IMP-01@main-flows FR 11). */
  async function readAgain(space: Space, batchId: string, fileId: string) {
    const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, { files: [{ fileId }] });
    expect(started.statusCode, started.body).toBe(200);
    await work(space.householdId);
  }
  /** The checks stored as of an earlier reading, whose balances met the neighbours' (synthetic). */
  const closedAt = (fileId: string, closing: string) =>
    db.owner.query(
      `UPDATE import_sessions.file_checks SET checks = jsonb_set(checks, '{bounds,closing}', to_jsonb($2::text))
        WHERE batch_file_id = $1`,
      [fileId, closing],
    );

  it("IMP-01@main-flows FR 11, IMP-08@main-flows FR 21: the target or a joined file read again — the files stay one row, with the account and its currency", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const saved = await decide(space, batchId, [create(jan, "Один"), into(feb, jan), into(mar, jan)]);
    expect(saved.statusCode, saved.body).toBe(200);
    for (const fileId of [jan, feb]) {
      await readAgain(space, batchId, fileId);
      expect((await rowsOfStep(space, batchId)).map((r) => [r.parts.length, r.decision])).toEqual([
        [3, "create"],
      ]);
      expect(await currenciesOf([jan, feb, mar])).toEqual(["EUR", "EUR", "EUR"]);
    }
    const applied = await apply(space, batchId);
    expect(applied.statusCode, applied.body).toBe(200);
    expect(await accountsOfSpace(space.householdId)).toHaveLength(1);
  });

  it.each([
    ["the row's offer gives way to the head's own", "77.90", "79.9"],
    ["a typed balance stays", "55.00", "55"],
  ])(
    "IMP-08@main-flows FR 21: a joined file read again as several accounts leaves the row — %s",
    async (_, amount, kept) => {
      const space = await newSpace();
      const tagged = (rows: readonly string[]) =>
        text(["Банк;Приклад Банк", "Дата;Сума;Валюта;Залишок;Опис;Мітка", ...rows]);
      const { batchId, fileIds } = await parsed(space, [
        tagged(["10.01.2026;-10.10;EUR;89.90;Ринок;Альфа", "20.01.2026;-10.00;EUR;79.90;Аптека;Бета"]),
        tagged(["05.02.2026;-1.00;EUR;78.90;Хліб;Альфа", "06.02.2026;-1.00;EUR;77.90;Сир;Бета"]),
      ]);
      const [head, next] = fileIds as [string, string];
      expect((await rowsOfStep(space, batchId)).map((r) => r.joined?.status)).toEqual(["proven"]);
      const saved = await decide(space, batchId, [
        own(head, { action: "create", name: "Один", balances: [{ currency: "EUR", amount }] }),
        into(next, head),
      ]);
      expect(saved.statusCode, saved.body).toBe(200);
      const again = await call(space, "POST", `/v1/import/batches/${batchId}/files/${next}/reparse`, {
        recipe: { schemaVersion: 1, file: { delimiter: ";" }, columns: [{ column: 6, role: "account" }] },
        confirmed: true,
      });
      expect(again.statusCode, again.body).toBe(200);
      const step = await call(space, "GET", `/v1/import/batches/${batchId}/accounts`);
      const rows = step.json().accounts as { parts: { fileId: string; key: string | null }[] }[];
      const keys = rows.flatMap((r) => r.parts).flatMap((p) => (p.fileId === next ? [p.key] : []));
      expect(keys).toHaveLength(2);
      const skipped = await decide(
        space,
        batchId,
        keys.map((account) => ({ kind: "file-account", fileId: next, account, action: "skip" })),
      );
      expect(skipped.statusCode, skipped.body).toBe(200);
      const done = await apply(space, batchId);
      expect(done.statusCode, done.body).toBe(200);
      await work(space.householdId);
      const [made] = await accountsOfSpace(space.householdId);
      const shown = await call(space, "GET", `/v1/accounts/${made!.id}`);
      expect(shown.json().currencies).toMatchObject([{ currency: "EUR", balance: { amount: kept } }]);
    },
  );

  it.each([
    [2, "still meet", []],
    [3, "still meet", []],
    [2, "no longer read", [{ column: 4, role: "ignore" }]],
    [3, "no longer read", [{ column: 4, role: "ignore" }]],
  ])(
    "IMP-08@main-flows FR 21: the target file read again as several accounts — the files put into it are asked again (%i files, balances %s)",
    async (count, _, more) => {
      const space = await newSpace();
      const tagged = (rows: readonly string[]) =>
        text(["Банк;Приклад Банк", "Дата;Сума;Валюта;Залишок;Опис;Мітка", ...rows]);
      const { batchId, fileIds } = await parsed(
        space,
        [
          tagged(["10.01.2026;-10.10;EUR;89.90;Ринок;Альфа", "20.01.2026;-10.00;EUR;79.90;Аптека;Бета"]),
          tagged(["05.02.2026;-1.00;EUR;78.90;Хліб;Альфа", "06.02.2026;-1.00;EUR;77.90;Сир;Бета"]),
          tagged(["05.03.2026;-1.00;EUR;76.90;Чай;Альфа", "06.03.2026;-1.00;EUR;75.90;Сік;Бета"]),
        ].slice(0, count),
      );
      const [head, ...rest] = fileIds as [string, ...string[]];
      expect((await rowsOfStep(space, batchId)).map((r) => r.joined?.status)).toEqual(["proven"]);
      const saved = await decide(space, batchId, [
        own(head, { action: "create", name: "Один" }),
        ...rest.map((f) => into(f, head)),
      ]);
      expect(saved.statusCode, saved.body).toBe(200);
      const again = await call(space, "POST", `/v1/import/batches/${batchId}/files/${head}/reparse`, {
        recipe: {
          schemaVersion: 1,
          file: { delimiter: ";" },
          columns: [{ column: 6, role: "account" }, ...more],
        },
        confirmed: true,
      });
      expect(again.statusCode, again.body).toBe(200);
      const step = await call(space, "GET", `/v1/import/batches/${batchId}/accounts`);
      const rows = step.json().accounts as {
        parts: { fileId: string; key: string | null }[];
        decision: string | null;
      }[];
      const left = rows.filter((r) => r.parts.some((p) => rest.includes(p.fileId)));
      expect(left.map((r) => [r.parts.map((p) => p.fileId), r.decision])).toEqual([[rest, null]]);
      expect((await apply(space, batchId)).statusCode).toBe(409);
    },
  );

  it("IMP-01@main-flows FR 11, IMP-08@main-flows FR 21: a file read again whose balances no longer meet — the files joined as proven are asked again", async () => {
    const space = await newSpace();
    const apart = statement(["05.02.2026;-1.00;EUR;50.00;Хліб", "06.02.2026;-1.00;EUR;49.00;Сир"]);
    const { batchId, fileIds } = await parsed(space, [FIRST, apart]);
    const [head, next] = fileIds as [string, string];
    // An earlier reading of the first file closed at the second one's opening: the two were proven then.
    await closedAt(head, "51.00");
    expect((await rowsOfStep(space, batchId)).map((r) => r.joined?.status)).toEqual(["proven"]);
    const saved = await decide(space, batchId, [create(head, "Один"), into(next, head)]);
    expect(saved.statusCode, saved.body).toBe(200);
    await readAgain(space, batchId, head);
    const rows = await rowsOfStep(space, batchId);
    expect(rows.map((r) => [r.parts.length, r.decision]).sort()).toEqual([
      [1, null],
      [1, "create"],
    ]);
    expect((await apply(space, batchId)).statusCode).toBe(409);
    expect(await written(space.householdId)).toEqual([]);
  });

  it("IMP-01@main-flows FR 11, IMP-08@main-flows FR 21: the target file read again and refused — the files put into it are asked again", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const saved = await decide(space, batchId, [create(jan, "Один"), into(feb, jan), into(mar, jan)]);
    expect(saved.statusCode, saved.body).toBe(200);
    await db.owner.query(`UPDATE import_sessions.batch_files SET format = 'xls' WHERE id = $1`, [jan]);
    await readAgain(space, batchId, jan);
    const rows = await rowsOfStep(space, batchId);
    expect(rows.map((r) => [r.parts.map((p) => p.fileId), r.decision])).toEqual([[[feb, mar], null]]);
    expect((await apply(space, batchId)).statusCode).toBe(409);
  });

  it("IMP-01@main-flows FR 11, IMP-08@main-flows FR 21: the target file read again for an existing account — the files put into it are asked again and can be answered", async () => {
    const space = await newSpace();
    const earlier = await parsed(space, [statement(["01.12.2025;100.00;EUR;100.00;Старт"])]);
    const made = await decide(space, earlier.batchId, [create(earlier.fileIds[0]!, "Наявний")]);
    expect(made.statusCode, made.body).toBe(200);
    expect((await apply(space, earlier.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    const [account] = await accountsOfSpace(space.householdId);
    const { batchId, jan, feb, mar } = await uploaded(space);
    const saved = await decide(space, batchId, [create(jan, "Один"), into(feb, jan), into(mar, jan)]);
    expect(saved.statusCode, saved.body).toBe(200);
    const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
      files: [{ fileId: jan, accountId: account!.id }],
    });
    expect(started.statusCode, started.body).toBe(200);
    await work(space.householdId);
    const undecided = (await rowsOfStep(space, batchId)).filter((r) => r.decision === null);
    expect(undecided.map((r) => r.parts.map((p) => p.fileId))).toContainEqual([feb, mar]);
    expect((await apply(space, batchId)).statusCode).toBe(409);
    const answered = await decide(space, batchId, [create(feb, "Два"), into(mar, feb)]);
    expect(answered.statusCode, answered.body).toBe(200);
  });

  it("IMP-01@main-flows FR 11: an account cleared by the request is not kept by the file's own decision either; another file's decision stays", async () => {
    const space = await newSpace();
    const earlier = await parsed(space, [statement(["01.12.2025;100.00;EUR;100.00;Старт"])]);
    expect((await decide(space, earlier.batchId, [create(earlier.fileIds[0]!, "Наявний")])).statusCode).toBe(
      200,
    );
    expect((await apply(space, earlier.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    const [account] = await accountsOfSpace(space.householdId);
    const { batchId, jan, feb } = await uploaded(space);
    const saved = await decide(
      space,
      batchId,
      [jan, feb].map((id) => own(id, { action: "existing", accountId: account!.id })),
    );
    expect(saved.statusCode, saved.body).toBe(200);
    const again = async (accountId: string | null) => {
      const res = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
        files: [{ fileId: jan, accountId }],
      });
      expect(res.statusCode, res.body).toBe(200);
      await work(space.householdId);
      const { rows } = await db.owner.query<{ id: string }>(
        `SELECT decision->>'fileId' AS id FROM import_sessions.decisions
          WHERE batch_id = $1 AND decision->>'action' = 'existing'`,
        [batchId],
      );
      return rows.map((r) => r.id).sort();
    };
    expect(await again(account!.id)).toEqual([jan, feb].sort());
    expect(await again(null)).toEqual([feb]);
  });

  it("IMP-08@main-flows FR 21: a target with no decision of its own read again, its balances no longer meet — the joined file is asked again", async () => {
    const space = await newSpace();
    const apart = statement(["05.02.2026;-1.00;EUR;50.00;Хліб", "06.02.2026;-1.00;EUR;49.00;Сир"]);
    const { batchId, fileIds } = await parsed(space, [FIRST, apart]);
    const [head, next] = fileIds as [string, string];
    await closedAt(head, "51.00");
    expect((await decide(space, batchId, [into(next, head)])).statusCode).toBe(200);
    await readAgain(space, batchId, head);
    expect((await decide(space, batchId, [create(head, "Один")])).statusCode).toBe(200);
    expect((await apply(space, batchId)).statusCode).toBe(409);
    expect(await written(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 21: a joined file retried while the read of its target is being refused is asked again", async () => {
    const space = await newSpace();
    const apart = statement(["05.02.2026;-1.00;EUR;50.00;Хліб", "06.02.2026;-1.00;EUR;49.00;Сир"]);
    const { batchId, fileIds } = await parsed(space, [FIRST, apart]);
    const [head, next] = fileIds as [string, string];
    await closedAt(head, "51.00");
    expect((await rowsOfStep(space, batchId)).map((r) => r.joined?.status)).toEqual(["proven"]);
    expect((await decide(space, batchId, [create(head, "Один"), into(next, head)])).statusCode).toBe(200);
    const again = (fileId: string) =>
      call(space, "POST", `/v1/import/batches/${batchId}/parse`, { files: [{ fileId }] });
    const waiting = async (n: number) => {
      for (let i = 0; i < 200; i++) {
        await db.owner.query(`SELECT pg_stat_clear_snapshot()`);
        const { rows } = await db.owner.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (rows[0]!.n >= n) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`fewer than ${n} sessions wait for a lock`);
    };
    await db.owner.query(`UPDATE import_sessions.batch_files SET format = 'xls' WHERE id = $1`, [head]);
    expect((await again(head)).statusCode).toBe(200);
    // Holds the retry of the second file after it rewrote its decision and before its commit.
    const gate = db.owner;
    await gate.query("BEGIN");
    await gate.query(`SELECT 1 FROM import_sessions.file_parses WHERE batch_file_id = $1 FOR UPDATE`, [next]);
    const retried = again(next).then((r) => r);
    await waiting(1);
    const working = work(space.householdId);
    await waiting(2);
    await gate.query("ROLLBACK");
    expect((await retried).statusCode).toBe(200);
    await working;
    await work(space.householdId);
    const joins = await db.owner.query(
      `SELECT decision FROM import_sessions.decisions WHERE batch_id = $1 AND decision ? 'intoFile'`,
      [batchId],
    );
    // The target is read again, now well; its balances never met the second file's.
    await db.owner.query(`UPDATE import_sessions.batch_files SET format = 'csv' WHERE id = $1`, [head]);
    expect((await again(head)).statusCode).toBe(200);
    await work(space.householdId);
    expect((await decide(space, batchId, [create(head, "Один")])).statusCode).toBe(200);
    const applied = await apply(space, batchId);
    expect(joins.rows).toEqual([]);
    expect(applied.statusCode).toBe(409);
  });

  it("IMP-01@main-flows FR 11, IMP-08@main-flows FR 21: the file between two joined ones read again for an existing account — the others, whose balances no longer meet, are asked again", async () => {
    const space = await newSpace();
    const earlier = await parsed(space, [statement(["01.12.2025;100.00;EUR;100.00;Старт"])]);
    const made = await decide(space, earlier.batchId, [create(earlier.fileIds[0]!, "Наявний")]);
    expect(made.statusCode, made.body).toBe(200);
    expect((await apply(space, earlier.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    const [account] = await accountsOfSpace(space.householdId);
    const before = await written(space.householdId);
    const { batchId, jan, feb, mar } = await uploaded(space);
    const saved = await decide(space, batchId, [create(jan, "Один"), into(feb, jan), into(mar, jan)]);
    expect(saved.statusCode, saved.body).toBe(200);
    const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
      files: [{ fileId: feb, accountId: account!.id }],
    });
    expect(started.statusCode, started.body).toBe(200);
    await work(space.householdId);
    const rows = await rowsOfStep(space, batchId);
    expect(rows.find((r) => r.parts.some((p) => p.fileId === mar))).toMatchObject({
      parts: [{ fileId: mar }],
      decision: null,
    });
    expect((await apply(space, batchId)).statusCode).toBe(409);
    expect(await written(space.householdId)).toEqual(before);
  });

  it("IMP-08@main-flows FR 21: removing the target file proposes the remaining files again", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const saved = await decide(space, batchId, [create(jan, "Один"), into(feb, jan), into(mar, jan)]);
    expect(saved.statusCode, saved.body).toBe(200);
    const removed = await call(space, "DELETE", `/v1/import/batches/${batchId}/files/${jan}`);
    expect(removed.statusCode, removed.body).toBe(200);
    const rows = await rowsOfStep(space, batchId);
    expect(rows.map((r) => [r.parts.map((p) => p.fileId), r.decision, r.joined?.status])).toEqual([
      [[feb, mar], null, "proven"],
    ]);
  });

  it("IMP-08@main-flows FR 21: files joined as proven are asked again once the file between them is removed and their balances no longer meet", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const saved = await decide(space, batchId, [create(jan, "Один"), into(feb, jan), into(mar, jan)]);
    expect(saved.statusCode, saved.body).toBe(200);
    const removed = await call(space, "DELETE", `/v1/import/batches/${batchId}/files/${feb}`);
    expect(removed.statusCode, removed.body).toBe(200);
    const rows = await rowsOfStep(space, batchId);
    expect(rows.map((r) => [r.parts.map((p) => p.fileId), r.decision])).toEqual([
      [[mar], null],
      [[jan], "create"],
    ]);
    expect((await apply(space, batchId)).statusCode).toBe(409);
    expect(await written(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 21: files joined as proven stay joined when the last of them is removed", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const saved = await decide(space, batchId, [create(jan, "Один"), into(feb, jan), into(mar, jan)]);
    expect(saved.statusCode, saved.body).toBe(200);
    const removed = await call(space, "DELETE", `/v1/import/batches/${batchId}/files/${mar}`);
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await rowsOfStep(space, batchId)).map((r) => [r.parts.length, r.decision])).toEqual([
      [2, "create"],
    ]);
  });

  it("IMP-08@main-flows FR 21: files joined as proven are asked again once the file between them moves to the history files", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const saved = await decide(space, batchId, [create(jan, "Один"), into(feb, jan), into(mar, jan)]);
    expect(saved.statusCode, saved.body).toBe(200);
    const moved = await call(space, "POST", `/v1/import/batches/${batchId}/files/${feb}/history-file`);
    expect(moved.statusCode, moved.body).toBeLessThan(300);
    expect((await rowsOfStep(space, batchId)).map((r) => [r.parts.map((p) => p.fileId), r.decision])).toEqual(
      [
        [[mar], null],
        [[jan], "create"],
      ],
    );
    expect((await apply(space, batchId)).statusCode).toBe(409);
    expect(await written(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 21: «Пропустити» on a joined row stays one skipped row on reload", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const first = await decide(space, batchId, [create(jan, "Один"), into(feb, jan), into(mar, jan)]);
    expect(first.statusCode, first.body).toBe(200);
    const skipped = await decide(
      space,
      batchId,
      [jan, feb, mar].map((id) => own(id, { action: "skip" })),
    );
    expect(skipped.statusCode, skipped.body).toBe(200);
    expect(await rowsOfStep(space, batchId)).toMatchObject([
      {
        parts: [{ fileId: jan }, { fileId: feb }, { fileId: mar }],
        decision: "skip",
        joined: { status: "proven", reasons: [] },
      },
    ]);
    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
    expect(await written(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 21: a joined row put into one existing account keeps why it is one on reload", async () => {
    const space = await newSpace();
    const earlier = await parsed(space, [statement(["01.12.2025;100.00;EUR;100.00;Старт"])]);
    const made = await decide(space, earlier.batchId, [create(earlier.fileIds[0]!, "Наявний")]);
    expect(made.statusCode, made.body).toBe(200);
    expect((await apply(space, earlier.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    const [account] = await accountsOfSpace(space.householdId);
    const { batchId, jan, feb, mar } = await uploaded(space);
    const saved = await decide(
      space,
      batchId,
      [jan, feb, mar].map((id) => own(id, { action: "existing", accountId: account!.id })),
    );
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await rowsOfStep(space, batchId)).toMatchObject([
      {
        parts: [{ fileId: jan }, { fileId: feb }, { fileId: mar }],
        decision: "existing",
        joined: { status: "proven", reasons: [], gaps: [{ from: "2026-02-16", to: "2026-02-28" }] },
      },
    ]);
  });
});

describe("IMP-08@main-flows FR 21: an offer to join which was not answered comes back", () => {
  /** Opens with 200.00 where January closed with 79.40: offered, never joined unasked. */
  const APART = statement(["15.02.2026;-20.15;EUR;179.85;Аптека"]);
  const offered = async (space: Space) => {
    const batch = await parsed(space, [JAN, APART]);
    return { batchId: batch.batchId, ids: batch.fileIds as [string, string] };
  };
  const creates = (ids: readonly string[], more: object = {}) =>
    ids.map((id, i) =>
      own(id, {
        action: "create",
        name: `Рахунок ${i + 1}`,
        balances: [{ currency: "EUR", amount: "10.00" }],
        ...more,
      }),
    );
  const storedDecisions = async (batchId: string) => {
    const { rows } = await db.owner.query<{ decision: Record<string, unknown> }>(
      `SELECT decision FROM import_sessions.decisions WHERE batch_id = $1 ORDER BY slot`,
      [batchId],
    );
    return rows.map((r) => r.decision);
  };

  it("IMP-08@main-flows FR 21: the saved default keeps the offer and the choice; a choice of the person takes the offer away", async () => {
    const space = await newSpace();
    const { batchId, ids } = await offered(space);
    const offer = { fileIds: ids, reasons: ["balance-mismatch"] };
    expect((await rowsOfStep(space, batchId)).map((r) => r.offer)).toEqual([offer, offer]);

    const saved = await decide(space, batchId, creates(ids, { byDefault: true }));
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().decisions.map((d: { decision: object }) => d.decision)).toMatchObject([
      { byDefault: true },
      { byDefault: true },
    ]);
    expect(await rowsOfStep(space, batchId)).toMatchObject([
      { decision: "create", offer },
      { decision: "create", offer },
    ]);

    const answered = await decide(space, batchId, creates(ids));
    expect(answered.statusCode, answered.body).toBe(200);
    expect(await rowsOfStep(space, batchId)).toMatchObject([
      { decision: "create", offer: null },
      { decision: "create", offer: null },
    ]);
    for (const d of await storedDecisions(batchId)) expect(d).not.toHaveProperty("byDefault");
  });

  it("IMP-08@main-flows FR 21: `byDefault` anywhere but «Створити рахунок» of a file's own account is refused and nothing is stored", async () => {
    const space = await newSpace();
    const { batchId, ids } = await offered(space);
    const table = await parsed(space, [
      text([
        "Дата;Рахунок;Опис;Сума;Валюта",
        "13.10.2026;Моно;Кава;-45.00;EUR",
        "14.10.2026;Депозит;Відсотки;5.00;EUR",
        "15.10.2026;Моно;Аптека;-80.00;EUR",
        "16.10.2026;Депозит;Відсотки;4.00;EUR",
      ]),
    ]);
    const listed = (await rowsOfStep(space, table.batchId)) as unknown as { parts: { key: string }[] }[];
    expect(listed.map((r) => r.parts[0]!.key)).toEqual(["a0", "a1"]);
    const cases: [string, object][] = [
      [batchId, own(ids[1], { action: "existing", accountId: randomUUID(), byDefault: true })],
      [batchId, own(ids[1], { action: "merge", intoFile: ids[0], byDefault: true })],
      [batchId, own(ids[1], { action: "skip", byDefault: true })],
      [
        table.batchId,
        { ...own(table.fileIds[0]!, { action: "create", name: "Перший", byDefault: true }), account: "a0" },
      ],
    ];
    for (const [batch, decision] of cases) {
      const refused = await decide(space, batch, [decision]);
      expect(refused.statusCode, refused.body).toBe(422);
      expect(await storedDecisions(batch)).toEqual([]);
    }
  });

  it("IMP-08@main-flows FR 21: the apply makes the same accounts and writes the same amounts with `byDefault` as without", async () => {
    const applied = async (more: object) => {
      const space = await newSpace();
      const { batchId, ids } = await offered(space);
      expect((await decide(space, batchId, creates(ids, more))).statusCode).toBe(200);
      const done = await apply(space, batchId);
      expect(done.statusCode, done.body).toBe(200);
      await work(space.householdId);
      return {
        accounts: (await accountsOfSpace(space.householdId)).map((a) => a.name),
        amounts: (await written(space.householdId)).map((t) => t.amount),
      };
    };
    const plain = await applied({});
    expect(plain.accounts).toEqual(["Рахунок 1", "Рахунок 2"]);
    expect(plain.amounts).toHaveLength(4);
    expect(await applied({ byDefault: true })).toEqual(plain);
  });

  it("IMP-08@main-flows FR 21: defaults of files proven since, applied without opening «Рахунки» again, ask for the account; nothing is written until the one row is saved", async () => {
    const space = await newSpace();
    // Begins with another balance than any file closes with: the three are offered, not proven.
    const odd = statement(["01.03.2026;-1.00;EUR;10.00;Інше"]);
    const batch = await parsed(space, [JAN, FEB, odd]);
    const [jan, feb, other] = batch.fileIds as [string, string, string];
    const { batchId } = batch;
    const saved = await decide(space, batchId, creates([jan, feb, other], { byDefault: true }));
    expect(saved.statusCode, saved.body).toBe(200);
    const removed = await call(space, "DELETE", `/v1/import/batches/${batchId}/files/${other}`);
    expect(removed.statusCode, removed.body).toBe(200);

    const ready = await call(space, "GET", `/v1/import/batches/${batchId}/readiness`);
    expect(ready.json()).toMatchObject({
      ready: false,
      refusals: [
        {
          code: "confirm-account",
          files: [
            { fileId: jan, missing: true },
            { fileId: feb, missing: true },
          ],
        },
      ],
    });
    const refused = await apply(space, batchId);
    expect(refused.statusCode, refused.body).toBe(409);
    await work(space.householdId);
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
    expect(await written(space.householdId)).toEqual([]);

    const again = await decide(space, batchId, [create(jan, "Один"), into(feb, jan)]);
    expect(again.statusCode, again.body).toBe(200);
    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    await work(space.householdId);
    expect((await accountsOfSpace(space.householdId)).map((a) => a.name)).toEqual(["Один"]);
    expect((await written(space.householdId)).map((t) => t.amount)).toEqual([
      "-10.1",
      "-5.25",
      "-5.25",
      "-20.15",
    ]);
  });

  it("IMP-08@main-flows FR 21: saved defaults of files that are proven now give one undecided row, and saving it makes ONE account", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const saved = await decide(space, batchId, creates([jan, feb, mar], { byDefault: true }));
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await rowsOfStep(space, batchId)).toMatchObject([
      { parts: [{ fileId: jan }, { fileId: feb }, { fileId: mar }], decision: null, offer: null },
    ]);
    const again = await decide(space, batchId, [create(jan, "Один"), into(feb, jan), into(mar, jan)]);
    expect(again.statusCode, again.body).toBe(200);
    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    await work(space.householdId);
    expect(await accountsOfSpace(space.householdId)).toHaveLength(1);
    for (const d of await storedDecisions(batchId)) expect(d).not.toHaveProperty("byDefault");
  });

  it("IMP-08@main-flows FR 21: an apply already started when the question appeared finishes with what it was accepted with, once; a retry gives the stored result", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    const saved = await decide(space, batchId, creates([jan, feb, mar], { byDefault: true }));
    expect(saved.statusCode, saved.body).toBe(200);
    await db.owner.query(
      `INSERT INTO import_sessions.batch_applications
       (household_id, batch_id, result, applied_by, applied_at, in_progress, from_state, attempt_id)
       VALUES ($1, $2, '{"counts":{}}', $3, $4, true, 'parsed', $5)`,
      [space.householdId, batchId, space.accountId, new Date(now), randomUUID()],
    );
    await db.owner.query(`UPDATE import_sessions.batches SET state = 'applied' WHERE id = $1`, [batchId]);
    const [a, b] = await Promise.all([apply(space, batchId), apply(space, batchId)]);
    expect([a.statusCode, b.statusCode], a.body + b.body).toEqual([200, 200]);
    await work(space.householdId);
    const rows = await written(space.householdId);
    expect(rows).toHaveLength(8);
    expect(await accountsOfSpace(space.householdId)).toHaveLength(3);
    const again = await apply(space, batchId);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().first).toBe(false);
    expect(await written(space.householdId)).toEqual(rows);
  });
});
