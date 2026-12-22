import { randomBytes, randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  createAccountStatements,
  type AccountStatements,
} from "../src/modules/accounts/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createCategorizationServices, createRefundCategories } from "../src/modules/categorization/index.ts";
import {
  createTransferMatchingServices,
  createRefundPairLookup,
} from "../src/modules/transfer-matching/index.ts";
import { rollbackPairRelease } from "../src/wiring.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import {
  testVirusScanner,
  createFileStorage,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createFxRates, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import {
  createImportCategoryCarry,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import {
  createImportedTransactions,
  createHoldSettlement,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * FIN-12@accounts FR 17: the temporary adjustment of an account with imports, recounted by the next imported statement
 * with a closing balance. The whole path on a real PostgreSQL: «Оновити залишок» through the API, a file uploaded,
 * parsed and applied, the balance step run by the worker of import-sessions with the real accounts side, the rollback of
 * the batch. Synthetic data only.
 */
const WEB = "http://localhost:5173";
const nowMs = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => nowMs };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let ledger: Ledger;
let statements: AccountStatements;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Account {
  readonly id: string;
  readonly ledgerAccountId: string;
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

/** A EUR account made from a file (source `import`) with «Початковий залишок» of `opening` on 2026-01-01. */
async function importedAccount(space: Space, opening: string): Promise<Account> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "monobank",
    balance: { amount: opening, currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  await db.owner.query(`UPDATE accounts.accounts SET source = 'import' WHERE household_id = $1 AND id = $2`, [
    space.householdId,
    id,
  ]);
  const { rows } = await db.owner.query<{ ledger_account_id: string }>(
    `SELECT ledger_account_id FROM accounts.subaccounts WHERE household_id = $1 AND account_id = $2`,
    [space.householdId, id],
  );
  return { id, ledgerAccountId: rows[0]!.ledger_account_id };
}

const updateBalance = (space: Space, account: Account, amount: string) =>
  call(space, "POST", `/v1/accounts/${account.id}/balance`, { balance: { amount, currency: "EUR" } });
const read = async (space: Space, account: Account) =>
  (await call(space, "GET", `/v1/accounts/${account.id}`)).json();
const shown = async (space: Space, account: Account) =>
  (await read(space, account)).currencies[0].balance.amount as string;
const adjustmentsOf = async (space: Space, account: Account) =>
  ((await read(space, account)).adjustments as { amount: { amount: string }; date: string }[]).map((a) => ({
    amount: a.amount.amount,
    date: a.date,
  }));

interface Line {
  readonly date: string;
  readonly amount: string;
  readonly description: string;
}

/** A statement in `currency` whose figures agree: the opening is the closing minus its rows. */
function statement(lines: readonly Line[], closing: string | null, currency = "EUR"): Buffer {
  const sum = lines.reduce((s, l) => s.plus(l.amount), new Decimal(0));
  return Buffer.from(
    [
      ...(closing === null
        ? []
        : [`Вхідний залишок:;${new Decimal(closing).minus(sum).toFixed(2)} ${currency}`]),
      "Дата;Сума;Опис",
      ...lines.map((l) => `${l.date};${l.amount};${l.description}`),
      ...(closing === null ? [] : [`Кінцевий залишок:;${closing} ${currency}`]),
    ].join("\r\n") + "\r\n",
    "utf8",
  );
}

const directory = () => createAccountDirectory(db.databases.for("accounts"));

async function parse(space: Space, batchId: string): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: {
          files,
          keys,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          accounts: directory(),
          parser: isolatedStatementParser(),
        },
        now: clock.now,
        newId: randomUUID,
      }),
    ],
    households: async () => [space.householdId],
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
  expect(batchId).toBeTruthy();
}

/** Uploads the files to one batch for the account, parses them and applies the batch (the balance step stays queued). */
async function apply(space: Space, account: Account, ...contents: Buffer[]): Promise<string> {
  const created = await call(space, "POST", "/v1/import/batches", {});
  const batchId = created.json().id as string;
  const fileIds: string[] = [];
  for (const [i, bytes] of contents.entries()) {
    const boundary = `ws-${randomUUID()}`;
    const uploaded = await app.inject({
      method: "POST",
      url: `/v1/import/batches/${batchId}/files`,
      headers: {
        origin: WEB,
        ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="vypyska-${i}.csv"\r\nContent-Type: text/csv\r\n\r\n`,
        ),
        bytes,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    fileIds.push(
      ...(uploaded.json().files as { id: string }[]).map((f) => f.id).filter((id) => !fileIds.includes(id)),
    );
  }
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: fileIds.map((fileId) => ({ fileId, accountId: account.id })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await parse(space, batchId);
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  return batchId;
}

/** The balance steps queued so far, run by `workers` workers of import-sessions at once, with the real accounts. */
async function drain(space: Space, workers = 1): Promise<void> {
  const all = Array.from({ length: workers }, () =>
    createWorker({
      queues: [
        createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, undefined, undefined, {
          accounts: statements,
          newId: randomUUID,
        }),
      ],
      households: async () => [space.householdId],
      retryDelayMs: () => 0,
      deferDelayMs: 0,
    }),
  );
  try {
    await Promise.all(
      all.map(async (worker) => {
        for (let i = 0; i < 40; i++) {
          if ((await worker.tick()) === 0) break;
          await worker.idle();
        }
      }),
    );
  } finally {
    await Promise.all(all.map((w) => w.stop()));
  }
}

async function imports(space: Space, account: Account, ...contents: Buffer[]): Promise<string> {
  const batchId = await apply(space, account, ...contents);
  await drain(space);
  return batchId;
}

async function rollback(space: Space, batchId: string): Promise<void> {
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/rollback`, {});
  expect(res.statusCode, res.body).toBe(200);
  await drain(space);
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  ledger = createLedger(db.databases.for("ledger"));
  const pairs = rollbackPairRelease(audit, db.databases);
  const categories = createCategoryDirectory({
    db: db.databases.for("categories"),
    audit,
    newId: randomUUID,
  });
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  const lookup = createRefundPairLookup(db.databases.for("transfer-matching"));
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    scanner: testVirusScanner(),
    now: () => new Date(clock.now()),
  });
  const accounts = directory();
  const services = createAccountsServices({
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
  statements = createAccountStatements(db.databases.for("accounts"), services);
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        rateLimits: "off",
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: services,
        transferMatching: createTransferMatchingServices({
          candidates,
          rates: async (requests) => requests.map(() => null),
          paired: lookup.pairedIds,
          holds: {
            audit,
            sides: candidates,
            settlement: createHoldSettlement(db.databases.for("transactions"), { accounts, ledger, audit }),
          },
          refunds: {
            audit,
            sides: candidates,
            categories: createRefundCategories(db.databases.for("categorization"), categories),
          },
        }),
        categories: createCategoriesServices({ audit, clock, newId: randomUUID, usage: [] }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories,
          audit,
        }),
        transactions: createTransactionsServices({
          inRefundPair: lookup.inPair,
          accounts,
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: clock.now })),
            now: clock.now,
          }),
          audit,
          clock,
          newId: randomUUID,
        }),
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger,
              audit,
              newId: randomUUID,
              now: clock.now,
              merged: createImportCategoryCarry(db.databases.for("categorization")),
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
              pairs,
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

/** 5 200,00 € without the adjustment, «Оновити залишок» to 5 150,00 € → −50,00 € dated today. */
async function withAdjustment(opening = "5200.00", entered = "5150.00") {
  const space = await newSpace();
  const account = await importedAccount(space, opening);
  expect((await updateBalance(space, account, entered)).statusCode).toBe(200);
  return { space, account };
}

const COFFEE: Line = { date: "15.10.2026", amount: "-50.00", description: "Кава" };
/** A row that moves nothing: the statement's end is its date. */
const marker = (date: string): Line => ({ date, amount: "0.01", description: `Відсотки ${date}` });

describe("SEC FIN-12@accounts FR 17: the order of imports and rollbacks never leaves a wrong adjustment", () => {
  it("SEC FIN-12@accounts FR 17: October, then September, then August — every older statement's transactions are taken into the adjustment", async () => {
    const { space, account } = await withAdjustment();
    await imports(space, account, statement([marker("31.10.2026")], "5130.00"));
    await imports(space, account, statement([{ ...COFFEE, date: "20.09.2026" }], "5150.00"));
    await imports(
      space,
      account,
      statement([{ date: "20.08.2026", amount: "-30.00", description: "Книга" }], "5170.00"),
    );
    // 5 130,00 at 31.10 − (5 200,00 + 0,01 − 50,00 − 30,00)
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "9.99", date: "2026-10-31" }]);
    expect(await shown(space, account)).toBe("5130");
  });

  it("SEC FIN-12@accounts FR 17: a newer statement rolled back before its step ran does not take the older one with it", async () => {
    const { space, account } = await withAdjustment();
    const older = await apply(space, account, statement([marker("30.09.2026")], "5130.00"));
    const newer = await apply(space, account, statement([marker("31.10.2026")], "5100.00"));
    // The newer step is still to run (deferred, or being retried) when the older one runs, and is then rolled back.
    await db.owner.query(
      `UPDATE import_sessions.jobs SET run_after = now() + interval '1 hour'
        WHERE household_id = $1 AND payload->>'batchId' = $2 AND payload->>'direction' = 'apply'`,
      [space.householdId, newer],
    );
    await drain(space);
    await rollback(space, newer);
    await drain(space);
    expect(older).toBeTruthy();
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-70.01", date: "2026-09-30" }]);
    expect(await shown(space, account)).toBe("5130");
  });

  it("SEC FIN-12@accounts FR 17: rolling back the newer statement leaves the older one's closing balance, not the rolled-back one's", async () => {
    const { space, account } = await withAdjustment();
    const october = await imports(space, account, statement([marker("31.10.2026")], "5100.00"));
    await imports(space, account, statement([{ ...COFFEE, date: "20.09.2026" }], "5130.00"));
    await rollback(space, october);
    // 5 130,00 at 20.09 − (5 200,00 − 50,00)
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-20", date: "2026-09-20" }]);
    expect(await shown(space, account)).toBe("5130");
  });

  it("SEC FIN-12@accounts FR 17: rolling back the newer statement after the person updated the balance keeps the person's figure", async () => {
    const { space, account } = await withAdjustment();
    const october = await imports(space, account, statement([marker("31.10.2026")], "5100.00"));
    await imports(space, account, statement([{ ...COFFEE, date: "20.09.2026" }], "5130.00"));
    await updateBalance(space, account, "5000.00");
    const kept = await adjustmentsOf(space, account);
    await rollback(space, october);
    expect(await adjustmentsOf(space, account)).toEqual(kept);
  });

  it("SEC FIN-12@accounts FR 17: rolling back the newest of three leaves the newest that remains, with every transaction in it", async () => {
    const { space, account } = await withAdjustment();
    const october = await imports(space, account, statement([marker("31.10.2026")], "5100.00"));
    await imports(
      space,
      account,
      statement([{ date: "20.08.2026", amount: "-30.00", description: "Книга" }], "5170.00"),
    );
    await imports(space, account, statement([{ ...COFFEE, date: "20.09.2026" }], "5130.00"));
    await rollback(space, october);
    // 5 130,00 at 20.09 − (5 200,00 − 30,00 − 50,00)
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "10", date: "2026-09-20" }]);
    expect(await shown(space, account)).toBe("5130");
  });

  it("SEC FIN-12@accounts FR 17: the recount after a rollback waits until the rows a later batch skipped are written back", async () => {
    const { space, account } = await withAdjustment();
    const file = statement([marker("31.10.2026")], "5130.00");
    const first = await imports(space, account, file);
    await imports(space, account, file);
    const step = async () =>
      (
        await db.owner.query<{ state: string }>(
          `SELECT state FROM import_sessions.statement_steps WHERE household_id = $1 AND batch_id = $2`,
          [space.householdId, first],
        )
      ).rows[0]!.state;
    await rollback(space, first);
    expect(await step()).toBe("done");
    // This worker has no restore handler; the job is ended by hand.
    const { rowCount } = await db.owner.query(
      `UPDATE import_sessions.jobs SET state = 'done', finished_at = now()
        WHERE household_id = $1 AND name = 'import-sessions.restore-skipped'`,
      [space.householdId],
    );
    expect(rowCount).toBe(1);
    await drain(space);
    expect(await step()).toBe("reverted");
    expect(await shown(space, account)).toBe("5130");
  });

  it("SEC FIN-12@accounts FR 17: a newer statement of another account of the space does not count", async () => {
    const { space, account } = await withAdjustment();
    const other = await importedAccount(space, "100.00");
    await imports(space, other, statement([marker("31.10.2026")], "900.00"));
    await imports(space, account, statement([marker("20.09.2026")], "5130.00"));
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-70.01", date: "2026-09-20" }]);
  });

  it("SEC FIN-12@accounts FR 17: the person's answer on an older statement stands — «update» counts by itself, a newer «keep» is not recounted", async () => {
    const { space, account } = await withAdjustment();
    const answered = async (choice: "update" | "keep", content: Buffer) => {
      const batchId = await apply(space, account, content);
      await db.owner.query(
        `UPDATE import_sessions.statement_steps SET choice = $3 WHERE household_id = $1 AND batch_id = $2`,
        [space.householdId, batchId, choice],
      );
      await drain(space);
    };
    await imports(space, account, statement([marker("31.10.2026")], "5130.00"));
    await answered("keep", statement([marker("10.11.2026")], "5000.00"));
    await imports(space, account, statement([marker("30.09.2026")], "5120.00"));
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-70.01", date: "2026-10-31" }]);
    await answered("update", statement([marker("20.08.2026")], "5110.00"));
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-90.01", date: "2026-08-20" }]);
  });
});
