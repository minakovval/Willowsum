import { randomBytes, randomUUID } from "node:crypto";
import { Decimal, Money } from "@willowsum/domain-kernel";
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

/** `work` with a recount that takes longer than PostgreSQL's deadlock check (1 s), as when the account's lock is busy. */
async function slowly(work: () => Promise<unknown>): Promise<void> {
  const fast = statements;
  statements = {
    ...fast,
    reconcile: async (householdId, statement) => {
      const result = await fast.reconcile(householdId, statement);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      return result;
    },
  };
  try {
    await work();
  } finally {
    statements = fast;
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

const stepStates = async (space: Space) =>
  (
    await db.owner.query<{ end: string; state: string; refusal: string | null }>(
      `SELECT statement_end::text AS end, state, refusal FROM import_sessions.statement_steps
        WHERE household_id = $1 ORDER BY statement_end, batch_id`,
      [space.householdId],
    )
  ).rows;

/** The journal's adjustment events of the space, oldest first: what was posted and what reversed. */
const journal = async (space: Space) =>
  (
    await db.owner.query<{ reversal: boolean; date: string }>(
      `SELECT reverses_entry_id IS NOT NULL AS reversal, operation_date::text AS date FROM ledger.entries
        WHERE household_id = $1 AND event_type IN ('balance-adjustment', 'reversal') ORDER BY recorded_at, id`,
      [space.householdId],
    )
  ).rows;

const adjustmentAudit = async (space: Space) =>
  (
    await db.owner.query<{ action: string }>(
      `SELECT action FROM audit.entries WHERE household_id = $1 AND entity_type = 'accounts.balance-adjustment'
        ORDER BY occurred_at, id`,
      [space.householdId],
    )
  ).rows.map((r) => r.action);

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

describe("FIN-12@accounts FR 17: the next imported statement recounts the temporary adjustment", () => {
  it("FIN-12@accounts AC16: an imported account at 5 200,00 €, 5 150,00 € entered — «Коригування залишку» −50,00 €, the balance 5 150,00 €, a closed account has no such action", async () => {
    const { space, account } = await withAdjustment();
    expect(await shown(space, account)).toBe("5150");
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-50", date: "2026-11-20" }]);
    await updateBalance(space, account, "0.00");
    const closed = await call(space, "POST", `/v1/accounts/${account.id}/close`, { closedOn: "2026-11-20" });
    expect(closed.statusCode, closed.body).toBe(200);
    const refused = await updateBalance(space, account, "10.00");
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().code).toBe("ACCOUNT_CLOSED");
  });

  it("FIN-12@accounts AC17: a statement with a −50,00 € transaction ending at 5 150,00 € removes the adjustment by its reversal alone, and the audit log shows the removal", async () => {
    const { space, account } = await withAdjustment();
    await imports(space, account, statement([COFFEE], "5150.00"));
    expect(await shown(space, account)).toBe("5150");
    expect(await adjustmentsOf(space, account)).toEqual([]);
    expect(await journal(space)).toEqual([
      { reversal: false, date: "2026-11-20" },
      { reversal: true, date: expect.any(String) },
    ]);
    expect(await adjustmentAudit(space)).toEqual(["create", "delete"]);
  });

  it("FIN-12@accounts AC18: a statement ending at 5 130,00 € without new transactions changes it to −70,00 € dated the statement's end — a reversal and a new posting, one adjustment", async () => {
    const { space, account } = await withAdjustment();
    await imports(space, account, statement([{ ...marker("31.10.2026"), amount: "0.00" }], "5130.00"));
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-70", date: "2026-10-31" }]);
    expect(await shown(space, account)).toBe("5130");
    expect((await journal(space)).map((e) => e.reversal).sort()).toEqual([false, false, true]);
  });

  it("FIN-12@accounts FR 17: a statement without a closing balance, and one in another currency, leave the adjustment as it is", async () => {
    const { space, account } = await withAdjustment();
    await imports(space, account, statement([COFFEE], null));
    expect(await stepStates(space)).toEqual([]);
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-50", date: "2026-11-20" }]);
    // A USD statement for the EUR account: the apply does not take it, and the account has no USD to recount.
    expect(
      await statements.reconcile(space.householdId, {
        accountId: account.id,
        statementEnd: "2026-10-31",
        closingBalance: Money.of("900.00", "USD"),
      }),
    ).toEqual({ kind: "not-found" });
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-50", date: "2026-11-20" }]);
  });

  it("FIN-12@accounts FR 17: rolling back the batch that removed or recomputed the adjustment gives it back as it was", async () => {
    const { space, account } = await withAdjustment();
    const removing = await imports(space, account, statement([COFFEE], "5150.00"));
    await rollback(space, removing);
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-50", date: "2026-11-20" }]);
    expect(await shown(space, account)).toBe("5150");
    const changing = await imports(space, account, statement([marker("20.10.2026")], "5130.00"));
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-70.01", date: "2026-10-20" }]);
    await rollback(space, changing);
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-50", date: "2026-11-20" }]);
    expect(await shown(space, account)).toBe("5150");
  });

  it("FIN-12@accounts FR 17: an older statement imported after a newer one does not overrule it — the newer closing balance is recounted with the older transactions", async () => {
    const { space, account } = await withAdjustment();
    await imports(space, account, statement([marker("31.10.2026")], "5130.00"));
    const september = await imports(
      space,
      account,
      statement([{ ...COFFEE, date: "20.09.2026" }], "5150.00"),
    );
    // 5 130,00 at 31.10 − (5 200,00 + 0,01 − 50,00)
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-20.01", date: "2026-10-31" }]);
    expect(await shown(space, account)).toBe("5130");
    await rollback(space, september);
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-70.01", date: "2026-10-31" }]);
    expect(await shown(space, account)).toBe("5130");
  });

  it("FIN-12@accounts FR 17: the same statement again after the person updated the balance keeps the person's figure", async () => {
    const { space, account } = await withAdjustment();
    const october = statement([marker("31.10.2026")], "5130.00");
    await imports(space, account, october);
    await updateBalance(space, account, "5000.00");
    const kept = await adjustmentsOf(space, account);
    await imports(space, account, october);
    expect(await adjustmentsOf(space, account)).toEqual(kept);
    expect(await shown(space, account)).toBe("5000");
    expect((await stepStates(space)).map((s) => [s.end, s.state, s.refusal])).toEqual(
      expect.arrayContaining([
        ["2026-10-31", "refused", "superseded"],
        ["2026-10-31", "done", null],
      ]),
    );
  });

  it("FIN-12@accounts FR 17: several statements in one batch — the newest closing balance counts, and the rollback gives the adjustment back", async () => {
    const { space, account } = await withAdjustment();
    const batch = await imports(
      space,
      account,
      statement([marker("31.10.2026")], "5130.00"),
      statement([marker("30.09.2026")], "5200.01"),
    );
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-70.02", date: "2026-10-31" }]);
    await rollback(space, batch);
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-50", date: "2026-11-20" }]);
  });

  it("FIN-12@accounts FR 17: two imports applied and their steps run by two workers at once — one adjustment, the newer statement's", async () => {
    const { space, account } = await withAdjustment();
    await apply(space, account, statement([marker("31.10.2026")], "5130.00"));
    await apply(space, account, statement([marker("30.09.2026")], "5200.01"));
    await drain(space, 2);
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-70.02", date: "2026-10-31" }]);
    expect(await shown(space, account)).toBe("5130");
  });

  it("FIN-12@accounts FR 17, AC17: an older statement that brings the transaction the person's adjustment stood for removes it, also when a newer statement was imported before", async () => {
    const space = await newSpace();
    const account = await importedAccount(space, "5199.99");
    await imports(space, account, statement([marker("31.10.2026")], "5200.00"));
    await updateBalance(space, account, "5150.00");
    await imports(space, account, statement([{ ...COFFEE, date: "20.09.2026" }], "5149.99"));
    expect(await adjustmentsOf(space, account)).toEqual([]);
    expect(await shown(space, account)).toBe("5150");
  });

  it("FIN-12@accounts FR 17: statements imported from the newest back keep the newest closing balance, and their rollbacks in any order give the adjustment back", async () => {
    for (const order of [
      [0, 1, 2],
      [2, 1, 0],
      [1, 0, 2],
    ]) {
      const { space, account } = await withAdjustment();
      const books: Line = { date: "20.08.2026", amount: "-30.00", description: "Книги" };
      const batches = [
        await imports(space, account, statement([marker("31.10.2026")], "5130.00")),
        await imports(space, account, statement([{ ...COFFEE, date: "20.09.2026" }], "5150.00")),
        await imports(space, account, statement([books], "5200.00")),
      ];
      expect(await adjustmentsOf(space, account)).toEqual([{ amount: "9.99", date: "2026-10-31" }]);
      expect(await shown(space, account)).toBe("5130");
      for (const i of order) await rollback(space, batches[i]!);
      expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-50", date: "2026-11-20" }]);
      expect(await shown(space, account)).toBe("5150");
    }
  });

  it("FIN-12@accounts FR 17: the newer batch rolled back — the older statement that stays is recounted, not the closing balance rolled back", async () => {
    const { space, account } = await withAdjustment();
    const october = await imports(space, account, statement([marker("31.10.2026")], "5130.00"));
    await imports(space, account, statement([{ ...COFFEE, date: "20.09.2026" }], "5150.00"));
    await rollback(space, october);
    expect(await adjustmentsOf(space, account)).toEqual([]);
    expect(await shown(space, account)).toBe("5150");
  });

  it("FIN-12@accounts FR 17: a newer statement of the batch the account refuses (its end in the future) does not stop the older one", async () => {
    const { space, account } = await withAdjustment();
    await imports(
      space,
      account,
      statement([COFFEE], "5150.00"),
      statement([marker("30.11.2026")], "5150.01"),
    );
    expect(await adjustmentsOf(space, account)).toEqual([]);
    expect((await stepStates(space)).map((s) => [s.end, s.state, s.refusal])).toEqual([
      ["2026-10-15", "done", null],
      ["2026-11-30", "refused", "bad-date"],
    ]);
  });

  it("FIN-12@accounts FR 17: an older statement that waited for a newer one is recounted when the newer batch is rolled back", async () => {
    const { space, account } = await withAdjustment();
    const newer = await apply(space, account, statement([marker("31.10.2026")], "5100.00"));
    await db.owner.query(
      `UPDATE import_sessions.jobs SET run_after = now() + interval '1 hour'
        WHERE household_id = $1 AND payload->>'batchId' = $2 AND payload->>'direction' = 'apply'`,
      [space.householdId, newer],
    );
    await imports(space, account, statement([{ ...COFFEE, date: "20.09.2026" }], "5130.00"));
    await db.owner.query(`UPDATE import_sessions.jobs SET run_after = now() WHERE household_id = $1`, [
      space.householdId,
    ]);
    await drain(space);
    await rollback(space, newer);
    // 5 130,00 at 20.09 − (5 200,00 − 50,00)
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-20", date: "2026-09-20" }]);
    expect(await shown(space, account)).toBe("5130");
  });

  it("FIN-12@accounts FR 17: the batch that removed the adjustment rolled back — the older statements imported after it are recounted, and all rolled back give the original", async () => {
    const { space, account } = await withAdjustment();
    const october = await imports(space, account, statement([marker("31.10.2026")], "5200.01"));
    expect(await adjustmentsOf(space, account)).toEqual([]);
    const september = await imports(
      space,
      account,
      statement([{ ...COFFEE, date: "20.09.2026" }], "5130.00"),
    );
    const books: Line = { date: "20.08.2026", amount: "-30.00", description: "Книги" };
    const august = await imports(space, account, statement([books], "5175.00"));
    await rollback(space, october);
    // 5 130,00 at 20.09 − (5 200,00 − 50,00 − 30,00)
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "10", date: "2026-09-20" }]);
    expect(await shown(space, account)).toBe("5130");
    await rollback(space, september);
    await rollback(space, august);
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-50", date: "2026-11-20" }]);
    expect(await shown(space, account)).toBe("5150");
  });

  it("FIN-12@accounts FR 17: of two statements with the same end, the one applied later is the newest", async () => {
    const { space, account } = await withAdjustment();
    const first = await imports(space, account, statement([marker("31.10.2026")], "5100.00"));
    const second = await imports(space, account, statement([marker("31.10.2026")], "5140.00"));
    // The later application goes to the lesser batch id, so that an order by id alone picks the other one.
    const later = first < second ? first : second;
    await db.owner.query(
      `UPDATE import_sessions.batch_applications
          SET applied_at = CASE WHEN batch_id = $2 THEN $3::timestamptz ELSE $4::timestamptz END
        WHERE household_id = $1`,
      [space.householdId, later, "2026-11-20T09:30:00Z", "2026-11-20T09:00:00Z"],
    );
    await imports(space, account, statement([marker("20.09.2026")], "5000.00"));
    expect(await shown(space, account)).toBe(later === first ? "5100" : "5140");
  });

  it("FIN-12@accounts FR 17: a retried step of the same file does not overrule the figure the person entered after its «before» was kept", async () => {
    const { space, account } = await withAdjustment();
    const october = statement([marker("31.10.2026")], "5130.00");
    await imports(space, account, october);
    const again = await apply(space, account, october);
    // As after a run that kept «before» and failed.
    await db.owner.query(
      `UPDATE import_sessions.statement_steps s
          SET before_recorded = true, before_delta = d.after_delta, before_date = d.after_date
         FROM import_sessions.statement_steps d
        WHERE s.household_id = $1 AND s.batch_id = $2 AND d.household_id = $1 AND d.state = 'done'`,
      [space.householdId, again],
    );
    await updateBalance(space, account, "5000.00");
    const kept = await adjustmentsOf(space, account);
    await drain(space);
    expect(await adjustmentsOf(space, account)).toEqual(kept);
    expect(await shown(space, account)).toBe("5000");
  });

  it("FIN-12@accounts FR 17: a batch of two statements rolled back under a later import — its two steps, taken at once by one worker, leave the later statement's adjustment, and its rollback the original", async () => {
    const { space, account } = await withAdjustment();
    const two = await imports(
      space,
      account,
      statement([marker("31.10.2026")], "5130.00"),
      statement([marker("30.09.2026")], "5200.01"),
    );
    // Its transactions add up to zero: its step leaves the adjustment as the two left it.
    const back: Line = { date: "19.08.2026", amount: "30.00", description: "Повернення" };
    const books: Line = { date: "20.08.2026", amount: "-30.00", description: "Книги" };
    const august = await imports(space, account, statement([back, books], "5175.00"));
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-70.02", date: "2026-10-31" }]);
    await slowly(() => rollback(space, two));
    // 5 175,00 at 20.08 − 5 200,00
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-25", date: "2026-08-20" }]);
    await rollback(space, august);
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-50", date: "2026-11-20" }]);
    expect(await shown(space, account)).toBe("5150");
  });

  it("FIN-12@accounts FR 17: a stored closing balance that is no amount ends the step as refused «bad-amount», not a job that keeps failing", async () => {
    const { space, account } = await withAdjustment();
    const batchId = await apply(space, account, statement([marker("31.10.2026")], "5130.00"));
    await db.owner.query(
      `UPDATE import_sessions.statement_steps SET closing = 'x' WHERE household_id = $1 AND batch_id = $2`,
      [space.householdId, batchId],
    );
    await drain(space);
    const { rows } = await db.owner.query(
      `SELECT state, refusal FROM import_sessions.statement_steps WHERE household_id = $1 AND batch_id = $2`,
      [space.householdId, batchId],
    );
    expect(rows).toEqual([{ state: "refused", refusal: "bad-amount" }]);
    expect(await adjustmentsOf(space, account)).toEqual([{ amount: "-50", date: "2026-11-20" }]);
  });
});
