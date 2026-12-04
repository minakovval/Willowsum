import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createCategoryDirectory, type CategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createCategoryBulkActions,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import {
  createImportedTransactions,
  createTransactionLookup,
  type ImportedRowInput,
} from "../src/modules/transactions/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { seedPostingAccount } from "./posting-account-rows.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Follow-ups of #666 (#674), on a real PostgreSQL with modules transactions, categorization, categories and ledger:
 *
 * - Decision 9 of the decision log 2026-11-20 «imp-rollback»: a category set by hand («вручну») at the
 *   moment of the rollback is not lost. The change holds the transaction's row `FOR SHARE` through module transactions'
 *   port while it writes; the rollback locks the batch's rows `FOR UPDATE`. Both orders are forced with a third
 *   connection holding a lock the second step needs, and each wait is seen in `pg_stat_activity` (no timing).
 * - The late carry of `transactions.import-merged` (#658) after the bank's row was rolled back: no category on the
 *   rolled-back row and no audit entry of it.
 *
 * The accounts module is the test's port (an EUR account). Synthetic data only.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-20T10:00:00Z");

let db: RealModulesDatabase;
let audit: AuditLog;
let directory: CategoryDirectory;
let app: ReturnType<typeof buildServer>;
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

interface Space {
  readonly householdId: string;
  readonly actorId: string;
  readonly eur: string;
  readonly sub: string;
}

async function newSpace(): Promise<Space> {
  const actorId = randomUUID();
  const { householdId } = await householdSpaces(db).ensureFirstSpace({
    accountId: actorId,
    displayName: "Олена Синтетична",
  });
  const eur = randomUUID();
  const sub = { subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() };
  const posting: PostingAccount = { accountId: eur, kind: "current", status: "active", subaccounts: [sub] };
  accountsOf.set(`${householdId}/${eur}`, posting);
  // The worker as src/wiring.ts wires it reads module accounts' own tables for the transactions hand-off (#1026).
  await seedPostingAccount(db.owner, householdId, posting);
  await createLedger(db.databases.for("ledger")).openAccount(
    householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: "asset", currency: "EUR", id: sub.ledgerAccountId },
  );
  return { householdId, actorId, eur, sub: sub.subaccountId };
}

/** Module transactions as src/wiring.ts gives it to module import-sessions (no `merged`: the event's job carries). */
const imported = () =>
  createImportedTransactions(db.databases.for("transactions"), {
    accounts,
    ledger: createLedger(db.databases.for("ledger")),
    audit,
    newId: randomUUID,
    now: () => NOW,
    categories: createTransactionCategoryRead(db.databases.for("categorization")),
  });

/** The apply's write of a batch: `amounts` as rows 1…n; `mergeInto` — row 1 merged with that manual transaction. */
async function writeBatch(s: Space, amounts: readonly string[], mergeInto?: string) {
  const batchId = randomUUID();
  const fileId = randomUUID();
  const rows: ImportedRowInput[] = amounts.map((amount, i) => ({
    fileId,
    row: i + 1,
    accountId: s.eur,
    amount: Money.of(amount, "EUR"),
    date: `2026-04-${String(11 + i).padStart(2, "0")}`,
    description: `SHOP ${i + 1}`,
    counterparty: null,
    balanceAfter: null,
    ...(i === 0 && mergeInto ? { mergeInto } : {}),
  }));
  await imported().write(
    s.householdId,
    { batchId, attemptId: randomUUID(), actorId: s.actorId, accountIds: [s.eur], fileIds: [fileId] },
    async (context) => {
      await context.create(rows);
      return { import: amounts.length };
    },
  );
  const { rows: ids } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_batch_id = $2 ORDER BY import_row`,
    [s.householdId, batchId],
  );
  return { batchId, ids: ids.map((r) => r.id) };
}

const rollback = (s: Space, batchId: string) =>
  imported().rollback(s.householdId, {
    batchId,
    actorId: s.actorId,
    accountIds: [s.eur],
    mode: "keep-changed",
  });

function setCategory(s: Space, transactionId: string, categoryId: string) {
  return app.inject({
    method: "PUT",
    url: `/v1/transactions/${transactionId}/category`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: s.actorId, householdId: s.householdId }),
      "content-type": "application/json",
    },
    payload: JSON.stringify({ categoryId }),
  });
}

/** An expense category of the space's tree (module categories writes the system tree on the first read). */
async function expenseCategory(s: Space): Promise<string> {
  const all = await directory.categories(s.householdId);
  return all.find((c) => c.kind === "expense" && c.state !== "retired")!.id;
}

async function categoryRows(householdId: string) {
  const { rows } = await db.owner.query<{
    transaction_id: string;
    category_id: string | null;
    source: string;
    version: number;
  }>(
    `SELECT transaction_id, category_id, source, version FROM categorization.transaction_categories
      WHERE household_id = $1 ORDER BY transaction_id`,
    [householdId],
  );
  return rows;
}

async function rolledBackIds(householdId: string): Promise<string[]> {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND rolled_back_at IS NOT NULL ORDER BY id`,
    [householdId],
  );
  return rows.map((r) => r.id);
}

/** The audit entries of module categorization in the space, after the worker ran (entity, id, action, changes). */
async function categorizationAudit(householdId: string) {
  const { rows } = await db.owner.query<{ entity_type: string; entity_id: string; action: string }>(
    `SELECT entity_type, entity_id, action FROM audit.entries
      WHERE household_id = $1 AND entity_type LIKE 'categorization.%' ORDER BY occurred_at, entity_id`,
    [householdId],
  );
  return rows;
}

/** The categorization hand-off jobs (each becomes an audit entry) of the space, any state. */
async function categorizationHandOffs(householdId: string) {
  const { rows } = await db.owner.query<{ transaction_id: string }>(
    `SELECT payload->>'transactionId' AS transaction_id FROM categorization.jobs
      WHERE household_id = $1 AND name = 'categorization.hand-off' ORDER BY created_at`,
    [householdId],
  );
  return rows.map((r) => r.transaction_id);
}

/**
 * Until a statement matching `pattern` waits for a lock (seen in `pg_stat_activity`), or `settled()` says the step
 * ended without waiting (the order the fix forbids: the test's assertions then fail). Bounded.
 */
async function waitingOn(pattern: string, settled: () => boolean): Promise<boolean> {
  for (let i = 0; i < 4000; i++) {
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1`,
      [pattern],
    );
    if (rows[0]!.n > 0) return true;
    if (settled()) return false;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error(`nothing waited on ${pattern}`);
}

function track<T>(p: Promise<T>): { promise: Promise<T>; settled: () => boolean } {
  let done = false;
  const promise = p.finally(() => {
    done = true;
  });
  return { promise, settled: () => done };
}

/** A third connection that holds a lock while the test lines up the two requests. */
async function holder(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: db.url });
  await client.connect();
  await client.query("BEGIN");
  return client;
}

async function runWorker(householdId: string): Promise<void> {
  for (let pass = 0; pass < 3; pass++) {
    const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
    try {
      await worker.tick();
      await worker.idle();
    } finally {
      await worker.stop();
    }
  }
}

beforeAll(async () => {
  db = await setupRealModules(8);
  audit = createAuditLog(db.databases.for("audit"));
  directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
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

describe("decision 9 (#674): a category set by hand at the moment of the rollback is not lost", () => {
  it("IMP-16@PoC FR 4: the change by hand holds the row first — the rollback waits for it, reads the category «вручну» and keeps the row with «Залишити змінені вручну» (1 rolled back, 1 kept)", async () => {
    const s = await newSpace();
    const category = await expenseCategory(s);
    const { batchId, ids } = await writeBatch(s, ["-30.00", "-40.00"]);
    const [changed, other] = ids as [string, string];
    // A rule's category on the row, so the third connection can hold it: the change waits there, holding its row.
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'rule')`,
      [s.householdId, changed, category],
    );
    const gate = await holder();
    await gate.query(
      `SELECT 1 FROM categorization.transaction_categories WHERE household_id = $1 AND transaction_id = $2 FOR UPDATE`,
      [s.householdId, changed],
    );
    const put = track(setCategory(s, changed, category));
    expect(await waitingOn("%transaction_categories%FOR UPDATE%", put.settled)).toBe(true);
    const rolled = track(rollback(s, batchId));
    // The rollback's lock of the batch's rows waits for the change's hold of its row.
    expect(await waitingOn("%ORDER BY id FOR UPDATE%", rolled.settled)).toBe(true);
    await gate.query("COMMIT");
    await gate.end();

    const res = await put.promise;
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ transactionId: changed, categoryId: category, source: "manual" });
    const result = await rolled.promise;
    expect(result).toMatchObject({
      first: true,
      mode: "keep-changed",
      counts: { rolledBack: 1, kept: 1, transfers: 0, restored: 0 },
      kept: [changed],
    });
    expect(await rolledBackIds(s.householdId)).toEqual([other]);
    expect(await categoryRows(s.householdId)).toEqual([
      { transaction_id: changed, category_id: category, source: "manual", version: 2 },
    ]);
    // The change's audit entry: one hand-off, of the kept row.
    expect(await categorizationHandOffs(s.householdId)).toEqual([changed]);
  });

  it("IMP-16@PoC FR 2: the rollback holds the rows first — the change by hand waits, then the transaction is «not found»: no category written, no audit entry", async () => {
    const s = await newSpace();
    const category = await expenseCategory(s);
    const { batchId, ids } = await writeBatch(s, ["-30.00", "-40.00"]);
    const [target] = ids as [string, string];
    // The rollback holds the batch's rows, then waits for the account's money lock the third connection holds.
    const gate = await holder();
    await gate.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('accounts.money:' || $1 || ':' || $2, 0))`,
      [s.householdId, s.eur.toLowerCase()],
    );
    const rolled = track(rollback(s, batchId));
    expect(await waitingOn("%accounts.money%", rolled.settled)).toBe(true);
    const put = track(setCategory(s, target, category));
    // The change's hold of the transaction's row waits for the rollback.
    expect(await waitingOn("%FOR SHARE%", put.settled)).toBe(true);
    await gate.query("COMMIT");
    await gate.end();

    expect(await rolled.promise).toMatchObject({
      first: true,
      counts: { rolledBack: 2, kept: 0, transfers: 0, restored: 0 },
      kept: [],
    });
    const res = await put.promise;
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toMatchObject({ code: "NOT_FOUND" });
    expect(await rolledBackIds(s.householdId)).toEqual([...ids].sort());
    expect(await categoryRows(s.householdId)).toEqual([]);
    expect(await categorizationHandOffs(s.householdId)).toEqual([]);
  });

  it("IMP-16@PoC FR 2: after the rollback a category set by hand on a rolled-back transaction is «not found» and writes nothing", async () => {
    const s = await newSpace();
    const category = await expenseCategory(s);
    const { batchId, ids } = await writeBatch(s, ["-30.00"]);
    expect((await rollback(s, batchId)).counts).toEqual({
      rolledBack: 1,
      kept: 0,
      transfers: 0,
      restored: 0,
    });
    const res = await setCategory(s, ids[0]!, category);
    expect(res.statusCode, res.body).toBe(404);
    expect(await categoryRows(s.householdId)).toEqual([]);
    expect(await categorizationHandOffs(s.householdId)).toEqual([]);
  });

  it("IMP-16@PoC FR 4: the bulk «Змінити категорію» write holds the row first too — the rollback waits for it and keeps the row (1 rolled back, 1 kept)", async () => {
    const s = await newSpace();
    const category = await expenseCategory(s);
    const { batchId, ids } = await writeBatch(s, ["-30.00", "-40.00"]);
    const [changed, other] = ids as [string, string];
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'rule')`,
      [s.householdId, changed, category],
    );
    const [target] = createCategoryBulkActions({
      db: db.databases.for("categorization"),
      transactions: createTransactionLookup(db.databases.for("transactions")),
      categories: directory,
    }).targets;
    const caller = { householdId: s.householdId, actorId: s.actorId, scoped: false };
    const before = (await target!.read(caller, [changed])).get(changed)!;
    const gate = await holder();
    await gate.query(
      `SELECT 1 FROM categorization.transaction_categories WHERE household_id = $1 AND transaction_id = $2 FOR UPDATE`,
      [s.householdId, changed],
    );
    const write = track(
      target!.write(caller, changed, before.version, {
        ...before.values,
        category: category,
        source: "manual",
      }),
    );
    expect(await waitingOn("%transaction_categories%", write.settled)).toBe(true);
    const rolled = track(rollback(s, batchId));
    // The rollback's lock of the batch's rows waits for the bulk write's hold of its row.
    expect(await waitingOn("%ORDER BY id FOR UPDATE%", rolled.settled)).toBe(true);
    await gate.query("COMMIT");
    await gate.end();

    expect(await write.promise).toMatchObject({ kind: "changed" });
    expect(await rolled.promise).toMatchObject({
      mode: "keep-changed",
      counts: { rolledBack: 1, kept: 1, transfers: 0, restored: 0 },
      kept: [changed],
    });
    expect(await rolledBackIds(s.householdId)).toEqual([other]);
    expect(await categoryRows(s.householdId)).toEqual([
      { transaction_id: changed, category_id: category, source: "manual", version: 2 },
    ]);
  });

  it("IMP-16@PoC FR 4: another space's transaction is «not found» through the hold — its row and its category stay as they were", async () => {
    const a = await newSpace();
    const b = await newSpace();
    const { ids } = await writeBatch(a, ["-30.00"]);
    const res = await setCategory(b, ids[0]!, await expenseCategory(b));
    expect(res.statusCode, res.body).toBe(404);
    expect(await categoryRows(a.householdId)).toEqual([]);
    expect(await categoryRows(b.householdId)).toEqual([]);
    expect(await categorizationHandOffs(b.householdId)).toEqual([]);
  });
});

describe("#674: the late carry of «Злито з імпортом» after the rollback (#658, IMP-04 FR 5)", () => {
  it("IMP-04@PoC FR 10: the job of `transactions.import-merged` runs after the bank's row was rolled back — no category on the rolled-back row, no audit entry of it; the manual one keeps its own", async () => {
    const s = await newSpace();
    const mine = await expenseCategory(s);
    const manual = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              description, note)
       VALUES ($1, $2, $3, $4, '-30.00', 'EUR', '2026-04-10', 'Обід', 'Синтетична нотатка')`,
      [s.householdId, manual, s.eur, s.sub],
    );
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'manual')`,
      [s.householdId, manual, mine],
    );
    const { batchId, ids } = await writeBatch(s, ["-30.00"], manual);
    const bank = ids[0]!;
    const { rows: merged } = await db.owner.query<{ merged_into: string | null }>(
      `SELECT merged_into FROM transactions.transactions WHERE id = $1`,
      [manual],
    );
    expect(merged[0]!.merged_into).toBe(bank);
    // The event's job has not run yet (the request's own run is left out): the rollback goes first.
    expect(await rollback(s, batchId)).toMatchObject({
      counts: { rolledBack: 1, kept: 0, transfers: 0, restored: 1 },
    });
    await runWorker(s.householdId);

    const { rows: jobs } = await db.owner.query<{ state: string }>(
      `SELECT state FROM categorization.jobs WHERE household_id = $1 AND name = 'categorization.import-merged'`,
      [s.householdId],
    );
    expect(jobs).toEqual([{ state: "done" }]);
    // Only the manual one's own category; nothing on the rolled-back bank's row, and no carry record either.
    expect(await categoryRows(s.householdId)).toEqual([
      { transaction_id: manual, category_id: mine, source: "manual", version: 1 },
    ]);
    const { rows: carries } = await db.owner.query(
      `SELECT 1 FROM categorization.carried_categories WHERE household_id = $1`,
      [s.householdId],
    );
    expect(carries).toEqual([]);
    expect(await categorizationHandOffs(s.householdId)).toEqual([]);
    expect(await categorizationAudit(s.householdId)).toEqual([]);
  });

  it("IMP-04@PoC FR 5: the same job before any rollback still carries the manual one's category onto the bank's row, with its one audit entry", async () => {
    const s = await newSpace();
    const mine = await expenseCategory(s);
    const manual = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              description, note)
       VALUES ($1, $2, $3, $4, '-30.00', 'EUR', '2026-04-10', 'Обід', 'Синтетична нотатка')`,
      [s.householdId, manual, s.eur, s.sub],
    );
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'manual')`,
      [s.householdId, manual, mine],
    );
    const { ids } = await writeBatch(s, ["-30.00"], manual);
    const bank = ids[0]!;
    await runWorker(s.householdId);
    expect(await categoryRows(s.householdId)).toEqual(
      [
        { transaction_id: manual, category_id: mine, source: "manual", version: 1 },
        { transaction_id: bank, category_id: mine, source: "manual", version: 1 },
      ].sort((x, y) => x.transaction_id.localeCompare(y.transaction_id)),
    );
    expect(await categorizationHandOffs(s.householdId)).toEqual([bank]);
    expect(await categorizationAudit(s.householdId)).toEqual([
      { entity_type: "categorization.transaction-category", entity_id: bank, action: "update" },
    ]);
  });
});
