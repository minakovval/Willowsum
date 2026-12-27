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
  createAccountList,
  createCreditAccounts,
  type AccountDirectory,
  type PostingAccount,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createBudgetAccounts } from "../src/modules/budget/index.ts";
import { createCashflowServices } from "../src/modules/cashflow/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createImportCategoryCarry,
  createTransactionCategories,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createGoalFlows, createGoalSpends } from "../src/modules/goals/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import {
  createBudgetTransactions,
  createCashflowMovements,
  createImportedTransactions,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createTransferProposalSides } from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { seedPostingAccount } from "./posting-account-rows.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-01@engine FR 3: a «в обробці» operation never counts twice in the spending or the balance through reversal and
 * rollback. The same real modules as imp01-pending-balance. The engine's switch is the test's. Synthetic data only.
 */
const WEB = "http://localhost:5173";
const clock = { now: () => Date.parse("2026-11-20T10:00:00Z") };
/** The spaces the new engine is on for. */
const engineOn = new Set<string>();

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
  readonly subaccountId: string;
  readonly ledgerAccountId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const eur = randomUUID();
  const sub = { subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() };
  const posting: PostingAccount = { accountId: eur, kind: "current", status: "active", subaccounts: [sub] };
  accountsOf.set(`${householdId}/${eur}`, posting);
  await seedPostingAccount(db.owner, householdId, posting);
  await ledger.openAccount(
    householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: "asset", currency: "EUR", id: sub.ledgerAccountId },
  );
  return {
    accountId,
    householdId,
    eur,
    subaccountId: sub.subaccountId,
    ledgerAccountId: sub.ledgerAccountId,
  };
}

function call(space: Space, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown) {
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

const transactionsPort = () =>
  createImportedTransactions(db.databases.for("transactions"), {
    accounts,
    ledger,
    audit,
    newId: randomUUID,
    now: clock.now,
    merged: createImportCategoryCarry(db.databases.for("categorization")),
    categories: createTransactionCategoryRead(db.databases.for("categorization")),
  });

/** The space's import queue as the worker runs it: the parse, and the restore of skipped rows after a rollback. */
async function work(space: Space): Promise<void> {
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
            accounts,
            parser: isolatedStatementParser(),
          },
          now: clock.now,
          newId: randomUUID,
        },
        {
          keys,
          transactions: transactionsPort(),
          pendingOutsideBalance: async (householdId) => engineOn.has(householdId),
          now: clock.now,
          newId: randomUUID,
        },
      ),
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
}

async function parsedBatch(space: Space, name: string, bytes: Buffer): Promise<string> {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const uploaded = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const fileIds = (uploaded.json().files as { id: string }[]).map((f) => f.id);
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: fileIds.map((fileId) => ({ fileId, accountId: space.eur })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space);
  return batchId;
}

/** A statement of `date;amount;status` rows with no printed balance (a day past 12 fixes the order of day and month). */
const statement = (...lines: readonly string[]) =>
  Buffer.from(["Дата;Сума;Опис;Статус", ...lines].join("\r\n") + "\r\n", "utf8");

const HOLD = "15.04.2026;-20.00;HOLD SHOP;В обробці";
const DONE = "16.04.2026;-20.20;HOLD SHOP;Виконано";
const FAILED = "15.04.2026;-20.00;HOLD SHOP;Невдала";
/** Another operation of the same account, so a file is never the same bytes as one before. */
const OTHER = "17.04.2026;-1.00;OTHER SHOP;Виконано";

/** A space with 100,00 EUR on the account. */
async function funded(on = true): Promise<Space> {
  const space = await newSpace();
  if (on) engineOn.add(space.householdId);
  const res = await call(space, "POST", "/v1/transactions", {
    accountId: space.eur,
    amount: { amount: "100.00", currency: "EUR" },
    date: "2026-03-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return space;
}

const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);

async function applied(space: Space, ...lines: readonly string[]): Promise<string> {
  const batchId = await parsedBatch(space, `${randomUUID()}.csv`, statement(...lines));
  const res = await apply(space, batchId);
  expect(res.statusCode, res.body).toBe(200);
  return batchId;
}

const rollback = async (space: Space, batchId: string) => {
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/rollback`, {
    // «Відкотити все»: the note carried to the completed row counts as the person's change, which is kept otherwise.
    mode: "all",
  });
  expect(res.statusCode, res.body).toBe(200);
};

async function balance(space: Space): Promise<string> {
  const money = await ledger.balanceAt(space.householdId, space.ledgerAccountId, "2026-12-31");
  return new Decimal(money.toDecimalString()).toFixed(2);
}

/** April's spending as «Грошовий потік» counts it. */
async function spent(space: Space): Promise<string> {
  const res = await call(space, "GET", "/v1/cashflow?type=month&period=2026-04");
  expect(res.statusCode, res.body).toBe(200);
  return new Decimal(res.json().months[0].expenses.amount).toFixed(2);
}

interface HoldRow {
  id: string;
  amount: string;
  status: string;
  bank_status: string | null;
  note: string | null;
}

/** The shown HOLD SHOP transactions: what the person sees of the operation. */
async function shown(space: Space): Promise<HoldRow[]> {
  const { rows } = await db.owner.query<HoldRow>(
    `SELECT id, trim_scale(amount)::text AS amount, status, bank_status, note FROM transactions.transactions
      WHERE household_id = $1 AND bank_description = 'HOLD SHOP' AND NOT hidden AND merged_into IS NULL
        AND rolled_back_at IS NULL`,
    [space.householdId],
  );
  return rows;
}

beforeAll(async () => {
  db = await setupRealModules(8);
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
  const rates = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        transactions: createTransactionsServices({
          accounts: accounts as AccountDirectory,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(rates), now: clock.now }),
          audit,
          clock,
          newId: randomUUID,
          pendingOutsideBalance: async (householdId) => engineOn.has(householdId),
        }),
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            pendingOutsideBalance: async (householdId) => engineOn.has(householdId),
            transactions: transactionsPort(),
          },
        }),
        cashflow: createCashflowServices({
          categories: createCategoryDirectory({
            db: db.databases.for("categories"),
            audit,
            newId: randomUUID,
          }),
          budgetAccounts: createBudgetAccounts(
            db.databases.for("budget"),
            createAccountList(db.databases.for("accounts")),
          ),
          transactions: createBudgetTransactions(db.databases.for("transactions")),
          categorization: createTransactionCategories(db.databases.for("categorization")),
          transfers: createTransferProposalSides({
            candidates: createTransferCandidates(db.databases.for("transactions")),
            rates: (requests) => rates.rates(requests),
          }),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
          movements: createCashflowMovements(db.databases.for("transactions")),
          goals: {
            ...createGoalFlows(db.databases.for("goals")),
            ...createGoalSpends(db.databases.for("goals")),
          },
          credit: createCreditAccounts(db.databases.for("accounts")),
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          ledger,
          clock,
        }),
        allowedOrigins: new Set([WEB]),
        rateLimits: "off",
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

/** The person's own −20,00 of the same day, which an import merges with the bank's row. */
async function manual(space: Space): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId: space.eur,
    amount: { amount: "-20.00", currency: "EUR" },
    date: "2026-04-15",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function ownRow(id: string) {
  const { rows } = await db.owner.query<{ hidden: boolean; merged_into: string | null }>(
    `SELECT hidden, merged_into FROM transactions.transactions WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

/** A rollback and the restore of the rows later batches skipped. */
async function undone(space: Space, batchId: string): Promise<void> {
  await rollback(space, batchId);
  await work(space);
}

const OTHER_2 = "18.04.2026;-2.00;OTHER SHOP;Виконано";

describe("IMP-01@engine FR 3: «Невдала» reverses a «в обробці» row merged with a manual one", () => {
  it("IMP-01@engine, AC 5: the bank's row stops counting and the manual one is the person's own again; a rollback merges them back", async () => {
    const space = await funded();
    const own = await manual(space);
    await applied(space, HOLD);
    const [held] = await shown(space);
    expect(await ownRow(own)).toMatchObject({ hidden: true, merged_into: held!.id });

    const failed = await applied(space, FAILED, OTHER);
    expect(await shown(space)).toEqual([]);
    expect(await ownRow(own)).toMatchObject({ hidden: false, merged_into: null });
    expect(await balance(space)).toBe("79.00");
    expect(await spent(space)).toBe("21.00");

    await undone(space, failed);
    expect(await shown(space)).toMatchObject([{ id: held!.id, bank_status: "processing" }]);
    expect(await ownRow(own)).toMatchObject({ hidden: true, merged_into: held!.id });
    expect(await balance(space)).toBe("80.00");
    expect(await spent(space)).toBe("20.00");
  });

  it("IMP-01@engine, AC 5: the person deletes their own one after «Невдала» — nothing of the operation counts, the rollback still goes", async () => {
    const space = await funded();
    const own = await manual(space);
    await applied(space, HOLD);
    const failed = await applied(space, FAILED, OTHER);
    const res = await call(space, "DELETE", `/v1/transactions/${own}`);
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect(await balance(space)).toBe("99.00");
    expect(await spent(space)).toBe("1.00");

    // The bank's row is back alone: «в обробці», so in the spending and not in the balance (AC 3).
    await undone(space, failed);
    expect(await shown(space)).toMatchObject([{ status: "pending", bank_status: "processing" }]);
    expect(await balance(space)).toBe("100.00");
    expect(await spent(space)).toBe("20.00");
  });

  it("IMP-01@engine, AC 3: the person changed the amount of their own one after «Невдала» — the rollback brings the bank's row back outside the balance", async () => {
    const space = await funded();
    const own = await manual(space);
    await applied(space, HOLD);
    const failed = await applied(space, FAILED, OTHER);
    const res = await call(space, "PATCH", `/v1/transactions/${own}`, {
      amount: { amount: "-25.00", currency: "EUR" },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await balance(space)).toBe("74.00");

    await undone(space, failed);
    expect(await ownRow(own)).toMatchObject({ hidden: false, merged_into: null });
    expect(await shown(space)).toMatchObject([{ status: "pending", bank_status: "processing" }]);
    expect(await balance(space)).toBe("75.00");
  });

  it("IMP-01@engine, AC 3, AC 4: their own one is merged into the completed row meanwhile — the rollback of «Невдала» never counts the operation twice in the balance", async () => {
    const space = await funded();
    const own = await manual(space);
    await applied(space, HOLD);
    const failed = await applied(space, FAILED, OTHER);
    await applied(space, "15.04.2026;-20.00;HOLD SHOP;Виконано", OTHER_2);
    expect((await ownRow(own)).hidden).toBe(true);
    expect(await balance(space)).toBe("77.00");

    await undone(space, failed);
    expect(await balance(space)).toBe("78.00");
  });

  it("IMP-01@engine FR 3: switch off — the merged row stays as today", async () => {
    const space = await funded(false);
    const own = await manual(space);
    await applied(space, HOLD);
    const [held] = await shown(space);
    await applied(space, FAILED, OTHER);
    expect(await shown(space)).toMatchObject([{ id: held!.id, bank_status: "processing" }]);
    expect(await ownRow(own)).toMatchObject({ hidden: true, merged_into: held!.id });
    expect(await balance(space)).toBe("79.00");
  });
});

describe("IMP-01@engine FR 3: a «Невдала» row skipped by a later batch comes back after the rollback", () => {
  /** A «в обробці», B and C «Невдала» for it; B rolled back. */
  async function chain(on: boolean, same: boolean) {
    const space = await funded(on);
    await applied(space, HOLD);
    const name = `${randomUUID()}.csv`;
    const b = await parsedBatch(space, name, statement(FAILED, OTHER));
    expect((await apply(space, b)).statusCode).toBe(200);
    await applied(space, FAILED, same ? OTHER : OTHER_2);
    await undone(space, b);
    return space;
  }

  it("IMP-01@engine, AC 5: the later batch's «Невдала» reverses the row the rollback gave back", async () => {
    const space = await chain(true, false);
    expect(await shown(space)).toEqual([]);
    expect(await balance(space)).toBe("98.00");
    expect(await spent(space)).toBe("2.00");
  });

  it("IMP-01@engine, AC 5: the same file in the later batch — its «Невдала» comes back too", async () => {
    const space = await chain(true, true);
    expect(await shown(space)).toEqual([]);
    expect(await balance(space)).toBe("99.00");
    expect(await spent(space)).toBe("1.00");
  });

  it("IMP-01@engine FR 3: switch off — the row stays back, as today", async () => {
    const space = await chain(false, false);
    expect(await shown(space)).toHaveLength(1);
    expect(await balance(space)).toBe("78.00");
    expect(await spent(space)).toBe("22.00");
  });
});

describe("IMP-01@engine FR 3: a skipped «в обробці» row returned after its completed one does not double", () => {
  /** A «в обробці»; B the same again; C the completed one; A rolled back. */
  async function replacedLater(on: boolean) {
    const space = await funded(on);
    const a = await applied(space, HOLD);
    await applied(space, HOLD, OTHER);
    await applied(space, DONE);
    await undone(space, a);
    return space;
  }

  it("IMP-01@engine, AC 4: the skipped row returned after its replacement is not written beside it", async () => {
    const space = await replacedLater(true);
    expect(await shown(space)).toMatchObject([{ amount: "-20.2", status: "posted", bank_status: null }]);
    expect(await balance(space)).toBe("78.80");
    expect(await spent(space)).toBe("21.20");
  });

  it("IMP-01@engine FR 3: switch off — the skipped row is written, as today", async () => {
    const space = await replacedLater(false);
    expect(await shown(space)).toHaveLength(2);
    expect(await balance(space)).toBe("58.80");
    expect(await spent(space)).toBe("41.20");
  });

  it("IMP-01@engine, AC 4: the completed copy in the same file as the skipped row", async () => {
    const space = await funded();
    const a = await applied(space, HOLD);
    await applied(space, HOLD, DONE);
    await undone(space, a);
    expect(await shown(space)).toMatchObject([{ amount: "-20.2", status: "posted" }]);
    expect(await spent(space)).toBe("20.20");
  });

  it("IMP-01@engine, AC 4: both copies skipped and returned together count once; the earlier rows rolled back in turn", async () => {
    const space = await funded();
    const a = await applied(space, HOLD);
    const c = await applied(space, DONE);
    await applied(space, HOLD, DONE, OTHER);
    await undone(space, a);
    await undone(space, c);
    expect(await shown(space)).toMatchObject([{ amount: "-20.2", status: "posted" }]);
    expect(await balance(space)).toBe("78.80");
    expect(await spent(space)).toBe("21.20");
  });
});

describe("IMP-01@engine FR 3: what the release of a manual one never touches", () => {
  const mergeInto = (space: Space, id: string, duplicateId: string) =>
    call(space, "POST", `/v1/transactions/${id}/merge`, { duplicateId });

  /** A «в обробці» row with two manual ones merged into it. */
  async function heldWithTwo() {
    const space = await funded();
    const own = await manual(space);
    await applied(space, HOLD);
    const [held] = await shown(space);
    const second = await manual(space);
    const merged = await mergeInto(space, held!.id, second);
    expect(merged.statusCode, merged.body).toBe(200);
    return { space, own, second, held: held!.id };
  }

  it("IMP-01@engine FR 3: two manual ones merged into the row — «Невдала» releases neither", async () => {
    const { space, own, second, held } = await heldWithTwo();
    await applied(space, FAILED, OTHER);
    expect(await shown(space)).toMatchObject([{ id: held, status: "posted" }]);
    for (const id of [own, second])
      expect(await ownRow(id)).toMatchObject({ hidden: true, merged_into: held });
    expect(await balance(space)).toBe("79.00");
  });

  it("IMP-01@engine FR 3: one of two manual ones is unmerged — the row stays in the balance for the other", async () => {
    const { space, second, held } = await heldWithTwo();
    const res = await call(space, "DELETE", `/v1/transactions/${second}/merge`);
    expect(res.statusCode, res.body).toBe(200);
    expect(await shown(space)).toMatchObject([{ id: held, status: "posted" }]);
    expect(await balance(space)).toBe("60.00");
  });

  it("IMP-01@engine FR 3: a bank's row merged into the «в обробці» one is not released as the person's own", async () => {
    const space = await funded();
    await applied(space, HOLD);
    const [held] = await shown(space);
    await applied(space, "15.04.2026;-7.00;TWIN SHOP;Виконано");
    expect(await shown(space)).toMatchObject([{ id: held!.id, bank_status: "processing" }]);
    const { rows } = await db.owner.query<{ id: string }>(
      `SELECT id FROM transactions.transactions WHERE household_id = $1 AND bank_description = 'TWIN SHOP'`,
      [space.householdId],
    );
    await db.owner.query(
      `UPDATE transactions.transactions SET hidden = true, merged_into = $2 WHERE id = $1`,
      [rows[0]!.id, held!.id],
    );
    await applied(space, FAILED, OTHER);
    expect(await ownRow(rows[0]!.id)).toMatchObject({ hidden: true, merged_into: held!.id });
  });

  it("IMP-01@engine FR 3: the released one can be merged by hand into another bank row", async () => {
    const space = await funded();
    const own = await manual(space);
    await applied(space, HOLD);
    await applied(space, FAILED, OTHER);
    await applied(space, "16.04.2026;-20.00;TWIN SHOP;Виконано", OTHER_2);
    const { rows } = await db.owner.query<{ id: string }>(
      `SELECT id FROM transactions.transactions WHERE household_id = $1 AND bank_description = 'TWIN SHOP'`,
      [space.householdId],
    );
    if ((await ownRow(own)).hidden) await call(space, "DELETE", `/v1/transactions/${own}/merge`);
    const res = await mergeInto(space, rows[0]!.id, own);
    expect(res.statusCode, res.body).toBe(200);
    expect(await ownRow(own)).toMatchObject({ hidden: true, merged_into: rows[0]!.id });
  });

  it("IMP-01@engine FR 3: switch off — a «Невдала» row of the same file applied again is not kept as skipped", async () => {
    const space = await funded(false);
    await applied(space, HOLD);
    await applied(space, FAILED, OTHER);
    await applied(space, FAILED, OTHER);
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM import_sessions.skipped_rows WHERE household_id = $1`,
      [space.householdId],
    );
    expect(rows[0]!.n).toBe(1);
  });
});
