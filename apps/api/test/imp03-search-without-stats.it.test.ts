import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModuleQueryRunner } from "../src/platform/db/module-db.ts";
import { holdCandidates } from "../src/modules/transactions/adapters/db/hold-reads.ts";
import { refundCandidates } from "../src/modules/transactions/adapters/db/refund-reads.ts";
import { transferCandidates } from "../src/modules/transactions/adapters/db/store.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-03@PoC FR 5 — the three candidate searches of pairs (transfer, refund, hold) on a real PostgreSQL: they stay
 * fast when the planner has no statistics of the space's rows (a first large import before autovacuum), and give the
 * same candidates in the same order. Synthetic data only.
 */
let db: RealModulesDatabase;

beforeAll(async () => {
  db = await setupRealModules(2);
  // No statistics unless a test runs ANALYZE itself.
  await db.owner.query("ALTER TABLE transactions.transactions SET (autovacuum_enabled = false)");
});

afterAll(async () => {
  await db?.close();
});

const TRANSFER = { windowDays: 3, sameCurrencyMinShare: "0.98", limit: 501 };
const REFUND = { windowDays: 120, limit: 501 };
const HOLD = { windowDays: 10, maxShare: "0.4", limit: 501 };

/** The three searches as the product runs them: the plan test explains the very statement each of them sends. */
const SEARCHES: Record<
  string,
  (q: ModuleQueryRunner, householdId: string, ids?: readonly string[]) => Promise<unknown[]>
> = {
  "transfer candidates": (q, h, ids) => transferCandidates(q, h, { ...TRANSFER, ...(ids && { ids }) }),
  "transfer candidates with the refused ones": (q, h, ids) =>
    transferCandidates(q, h, { ...TRANSFER, includeRefused: true, ...(ids && { ids }) }),
  "refund candidates": (q, h, ids) => refundCandidates(q, h, { ...REFUND, ...(ids && { ids }) }),
  "hold candidates": (q, h, ids) => holdCandidates(q, h, { ...HOLD, ...(ids && { ids }) }),
};

interface PlanNode {
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  "Rows Removed by Join Filter"?: number;
  Plans?: PlanNode[];
}

/** Rows of `transactions` the plan read, whether it kept or dropped them, over all loops. */
function rowsRead(node: PlanNode): number {
  const own =
    node["Relation Name"] === "transactions"
      ? (node["Actual Rows"] +
          (node["Rows Removed by Filter"] ?? 0) +
          (node["Rows Removed by Index Recheck"] ?? 0)) *
        node["Actual Loops"]
      : 0;
  return (node.Plans ?? []).reduce((sum, child) => sum + rowsRead(child), own);
}

/** Pairs a join put together only to drop them by its filter: debits × credits when the join has no selective key. */
function pairsDropped(node: PlanNode): number {
  const own = (node["Rows Removed by Join Filter"] ?? 0) * node["Actual Loops"];
  return (node.Plans ?? []).reduce((sum, child) => sum + pairsDropped(child), own);
}

/**
 * The plan of the statement `search` sends, run as the module's role under its row policy. The statement is taken from
 * the product function through a runner that records it, so the test keeps no copy of the SQL.
 */
async function explain(
  householdId: string,
  search: (typeof SEARCHES)[string],
  ids?: readonly string[],
): Promise<PlanNode> {
  let sent: { text: string; values: readonly unknown[] | undefined } | undefined;
  const recorder = {
    query: async (text: string, values?: readonly unknown[]) => {
      sent = { text, values };
      return { rows: [] };
    },
  } as unknown as ModuleQueryRunner;
  await search(recorder, householdId, ids);
  return db.databases.for("transactions").inHousehold(householdId, async (q) => {
    const { rows } = await q.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
      `EXPLAIN (ANALYZE, FORMAT JSON) ${sent!.text}`,
      sent!.values,
    );
    return rows[0]!["QUERY PLAN"][0]!.Plan;
  });
}

const OPERATIONS = 3_000;

/** A space written in bulk: four accounts, 5 % credits, a tenth pending, 150 merchants over 3 years. */
async function bulkSpace(): Promise<string> {
  const householdId = randomUUID();
  const accounts = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await db.owner.query(
    `INSERT INTO transactions.transactions
       (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, description, status)
     SELECT $1, gen_random_uuid(), ($2::uuid[])[1 + (abs(hashint4(i)) % 4)], gen_random_uuid(),
            CASE WHEN i % 20 = 0 THEN 10 + abs(hashint4(i * 7)) % 40 ELSE -(10 + abs(hashint4(i * 13)) % 40) END,
            'EUR', DATE '2023-11-20' + (abs(hashint4(i * 3)) % 1090), 'Крамниця ' || (abs(hashint4(i * 5)) % 150),
            'Оплата ' || i, CASE WHEN abs(hashint4(i * 11)) % 10 = 0 THEN 'pending' ELSE 'posted' END
       FROM generate_series(1, $3::int) AS i`,
    [householdId, accounts, OPERATIONS],
  );
  return householdId;
}

/**
 * One read of the space's rows is 3 000 (6 000 when the other space of state C is scanned over). Reading the space
 * again for each debit is millions.
 */
const AT_MOST = 3 * OPERATIONS;
/** Transfers: every debit against every credit is about 365 000 pairs here; joined by the day, a few thousand. */
const PAIRS_AT_MOST = 10 * OPERATIONS;

describe("IMP-03@PoC FR 5: the searches read the space once after a bulk write without fresh statistics", () => {
  let fresh: string;

  describe("state A: no statistics at all", () => {
    beforeAll(async () => {
      fresh = await bulkSpace();
    });

    it.each(Object.keys(SEARCHES))("%s", async (name) => {
      const found = await db.databases
        .for("transactions")
        .inHousehold(fresh, (q) => SEARCHES[name]!(q, fresh));
      expect(found.length).toBeGreaterThan(0);
      const plan = await explain(fresh, SEARCHES[name]!);
      expect(rowsRead(plan)).toBeLessThanOrEqual(AT_MOST);
      // FR 26, the check before a join: around one pair.
      const one = Object.values(found[0] as object).flatMap((side) => side?.transactionId ?? []);
      expect(rowsRead(await explain(fresh, SEARCHES[name]!, one))).toBeLessThanOrEqual(AT_MOST);
      if (name.startsWith("transfer")) expect(pairsDropped(plan)).toBeLessThanOrEqual(PAIRS_AT_MOST);
    });
  });

  describe("state C: statistics taken before the space was written", () => {
    let later: string;
    beforeAll(async () => {
      await db.owner.query("ANALYZE transactions.transactions");
      later = await bulkSpace();
    });

    it.each(Object.keys(SEARCHES))("%s", async (name) => {
      const found = await db.databases
        .for("transactions")
        .inHousehold(later, (q) => SEARCHES[name]!(q, later));
      expect(found.length).toBeGreaterThan(0);
      const plan = await explain(later, SEARCHES[name]!);
      expect(rowsRead(plan)).toBeLessThanOrEqual(AT_MOST);
      // FR 26, the check before a join: around one pair.
      const one = Object.values(found[0] as object).flatMap((side) => side?.transactionId ?? []);
      expect(rowsRead(await explain(later, SEARCHES[name]!, one))).toBeLessThanOrEqual(AT_MOST);
      if (name.startsWith("transfer")) expect(pairsDropped(plan)).toBeLessThanOrEqual(PAIRS_AT_MOST);
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The result of each search.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACCOUNT = { a: id(901), b: id(902) };

interface Op {
  n: number;
  amount: string;
  date: string;
  account?: keyof typeof ACCOUNT;
  currency?: string;
  counterparty?: string | null;
  description?: string | null;
  status?: "posted" | "pending";
  hidden?: boolean;
  split?: boolean;
  transfer?: boolean;
  merged?: boolean;
  rolledBack?: boolean;
  oneSided?: "flagged" | "marked" | "dismissed";
  batch?: string;
}

async function write(householdId: string, ops: readonly Op[]): Promise<void> {
  for (const op of ops) {
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, description,
          status, hidden, split_mode, transfer_id, merged_into, rolled_back_at, one_sided, source, import_batch_id)
       VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [
        householdId,
        id(op.n),
        ACCOUNT[op.account ?? "a"],
        op.amount,
        op.currency ?? "EUR",
        op.date,
        op.counterparty === undefined ? "Крамниця Тест" : op.counterparty,
        op.description ?? null,
        op.status ?? "posted",
        op.hidden ?? false,
        op.split ? "categories" : null,
        op.transfer ? randomUUID() : null,
        op.merged ? randomUUID() : null,
        op.rolledBack ? "2026-05-01T00:00:00Z" : null,
        op.oneSided ?? null,
        op.batch ? "imported" : "manual",
        op.batch ?? null,
      ],
    );
  }
}

const refuse = (table: "transfer_dismissals" | "transfer_unpairs", h: string, out: number, into: number) =>
  db.owner.query(
    `INSERT INTO transactions.${table} (household_id, outflow_id, inflow_id) VALUES ($1, $2, $3)`,
    [h, id(out), id(into)],
  );

const inSpace = <T>(h: string, work: (q: ModuleQueryRunner) => Promise<T>) =>
  db.databases.for("transactions").inHousehold(h, work);
const n = (transactionId: string) => Number(transactionId.slice(-12));

describe("IMP-03@PoC FR 5: the candidates, their order and limit", () => {
  const BATCH = id(800);
  let transfers: string;
  let refunds: string;
  let holds: string;

  beforeAll(async () => {
    transfers = randomUUID();
    await write(transfers, [
      { n: 1, amount: "-100", date: "2026-05-10" },
      { n: 2, amount: "100", date: "2026-05-10", account: "b", batch: BATCH },
      { n: 3, amount: "98", date: "2026-05-13", account: "b" },
      { n: 4, amount: "97.99", date: "2026-05-10", account: "b" },
      { n: 5, amount: "100.01", date: "2026-05-10", account: "b" },
      { n: 6, amount: "100", date: "2026-05-14", account: "b" },
      { n: 7, amount: "100", date: "2026-05-07", account: "b" },
      { n: 8, amount: "100", date: "2026-05-06", account: "b" },
      { n: 9, amount: "100", date: "2026-05-10" },
      { n: 10, amount: "41.50", currency: "UAH", date: "2026-05-10" },
      { n: 11, amount: "100", date: "2026-05-10", account: "b", status: "pending" },
      { n: 12, amount: "100", date: "2026-05-10", account: "b", hidden: true },
      { n: 13, amount: "100", date: "2026-05-10", account: "b", split: true },
      { n: 14, amount: "100", date: "2026-05-10", account: "b", transfer: true },
      { n: 15, amount: "100", date: "2026-05-10", account: "b", oneSided: "marked" },
      { n: 16, amount: "100", date: "2026-05-09", account: "b", oneSided: "flagged" },
      // Merged: the product hides the duplicate.
      { n: 17, amount: "100", date: "2026-05-10", account: "b", merged: true, hidden: true },
      // A debit of another date, for the order.
      { n: 18, amount: "-30", date: "2026-05-20", account: "b" },
      { n: 19, amount: "30", date: "2026-05-21" },
      // «Не пара» and «Роз'єднати».
      { n: 20, amount: "-20", date: "2026-04-01" },
      { n: 21, amount: "20", date: "2026-04-01", account: "b" },
      { n: 22, amount: "-10", date: "2026-03-01" },
      { n: 23, amount: "10", date: "2026-03-01", account: "b" },
      { n: 24, amount: "-100", date: "2026-05-10", hidden: true },
      { n: 25, amount: "-100", date: "2026-05-10", oneSided: "marked" },
    ]);
    await refuse("transfer_dismissals", transfers, 20, 21);
    await refuse("transfer_unpairs", transfers, 22, 23);
    // The same ids in another space stay there.
    await write(randomUUID(), [
      { n: 1, amount: "-100", date: "2026-05-10" },
      { n: 30, amount: "100", date: "2026-05-10", account: "b" },
    ]);

    refunds = randomUUID();
    await write(refunds, [
      { n: 1, amount: "-50", date: "2026-01-10", counterparty: "Крамниця  Альфа", description: "Чек" },
      { n: 2, amount: "50", date: "2026-01-10", counterparty: " крамниця альфа ", batch: BATCH },
      { n: 3, amount: "20", date: "2026-05-10", counterparty: "КРАМНИЦЯ АЛЬФА" },
      { n: 4, amount: "20", date: "2026-05-11", counterparty: "Крамниця Альфа" },
      { n: 5, amount: "20", date: "2026-01-09", counterparty: "Крамниця Альфа" },
      { n: 6, amount: "50.01", date: "2026-01-11", counterparty: "Крамниця Альфа" },
      { n: 7, amount: "50", date: "2026-01-11", counterparty: "Крамниця Альфа", account: "b" },
      { n: 8, amount: "50", date: "2026-01-11", counterparty: "Крамниця Альфа", currency: "UAH" },
      { n: 9, amount: "50", date: "2026-01-11", counterparty: "Крамниця Бета" },
      { n: 10, amount: "50", date: "2026-01-11", counterparty: "Крамниця Альфа", status: "pending" },
      { n: 11, amount: "50", date: "2026-01-11", counterparty: "Крамниця Альфа", hidden: true },
      { n: 12, amount: "50", date: "2026-01-11", counterparty: "Крамниця Альфа", split: true },
      { n: 13, amount: "50", date: "2026-01-11", counterparty: "Крамниця Альфа", merged: true },
      { n: 14, amount: "50", date: "2026-01-11", counterparty: "Крамниця Альфа", rolledBack: true },
      { n: 15, amount: "50", date: "2026-01-11", counterparty: "Крамниця Альфа", transfer: true },
      { n: 16, amount: "50", date: "2026-01-11", counterparty: "Крамниця Альфа", oneSided: "marked" },
      { n: 17, amount: "-5", date: "2026-01-10", counterparty: null },
      { n: 18, amount: "5", date: "2026-01-11", counterparty: null },
      { n: 19, amount: "-6", date: "2026-01-10", counterparty: "   " },
      { n: 20, amount: "6", date: "2026-01-11", counterparty: "   " },
    ]);
    await write(randomUUID(), [{ n: 30, amount: "50", date: "2026-01-11", counterparty: "Крамниця Альфа" }]);

    holds = randomUUID();
    const pending = { status: "pending" } as const;
    await write(holds, [
      { n: 1, amount: "-100", date: "2026-02-10", ...pending, description: "Холд" },
      { n: 2, amount: "-140", date: "2026-02-20", counterparty: " крамниця  тест ", batch: BATCH },
      { n: 3, amount: "-60", date: "2026-02-10" },
      { n: 4, amount: "-140.01", date: "2026-02-10" },
      { n: 5, amount: "-59.99", date: "2026-02-10" },
      { n: 6, amount: "-100", date: "2026-02-21" },
      { n: 7, amount: "-100", date: "2026-02-09" },
      { n: 8, amount: "-100", date: "2026-02-11", account: "b" },
      { n: 9, amount: "-100", date: "2026-02-11", currency: "UAH" },
      { n: 10, amount: "-100", date: "2026-02-11", counterparty: "Крамниця Бета" },
      { n: 11, amount: "-100", date: "2026-02-11", ...pending },
      { n: 12, amount: "-100", date: "2026-02-11", hidden: true },
      { n: 13, amount: "-100", date: "2026-02-11", split: true },
      { n: 14, amount: "-100", date: "2026-02-11", merged: true },
      { n: 15, amount: "-100", date: "2026-02-11", rolledBack: true },
      { n: 16, amount: "-100", date: "2026-02-11", transfer: true },
      { n: 17, amount: "-100", date: "2026-02-11", oneSided: "marked" },
      { n: 18, amount: "100", date: "2026-02-11" },
      { n: 19, amount: "-5", date: "2026-02-10", counterparty: null, ...pending },
      { n: 20, amount: "-5", date: "2026-02-11", counterparty: null },
      { n: 21, amount: "-5", date: "2026-02-10", counterparty: "  ", ...pending },
      { n: 22, amount: "-5", date: "2026-02-11", counterparty: "  " },
      { n: 23, amount: "-100", date: "2026-02-10", hidden: true, ...pending },
    ]);
    await write(randomUUID(), [{ n: 30, amount: "-100", date: "2026-02-11" }]);
  });

  const pairs = async (includeRefused?: boolean, limit = 501) =>
    (
      await inSpace(transfers, (q) =>
        transferCandidates(q, transfers, {
          ...TRANSFER,
          limit,
          ...(includeRefused ? { includeRefused } : {}),
        }),
      )
    ).map((c) => [
      n(c.outflow.transactionId),
      n(c.inflow.transactionId),
      ...("refused" in c ? [c.refused] : []),
    ]);

  it("IMP-03@PoC FR 2, FR 12, FR 22: transfer candidates, newest first, without «Не пара»", async () => {
    // The order: the earlier date of the pair, newest first; then the debit, then the credit.
    expect(await pairs()).toEqual([
      [18, 19],
      [1, 2],
      [1, 3],
      [1, 10],
      [1, 16],
      [1, 7],
      [22, 23],
    ]);
  });

  it("IMP-03@PoC FR 26: with the refused pairs, each marked", async () => {
    expect(await pairs(true)).toEqual([
      [18, 19, false],
      [1, 2, false],
      [1, 3, false],
      [1, 10, false],
      [1, 16, false],
      [1, 7, false],
      [20, 21, true],
      [22, 23, true],
    ]);
  });

  it("IMP-03@PoC FR 5: at most `limit` transfer candidates, the sides as written", async () => {
    expect(await pairs(false, 2)).toEqual([
      [18, 19],
      [1, 2],
    ]);
    const [, second] = await inSpace(transfers, (q) =>
      transferCandidates(q, transfers, { ...TRANSFER, limit: 2 }),
    );
    expect(second).toEqual({
      outflow: {
        transactionId: id(1),
        accountId: ACCOUNT.a,
        amount: expect.anything(),
        date: "2026-05-10",
        importBatchId: null,
      },
      inflow: {
        transactionId: id(2),
        accountId: ACCOUNT.b,
        amount: expect.anything(),
        date: "2026-05-10",
        importBatchId: BATCH,
      },
    });
    expect([second!.outflow.amount.toJSON(), second!.inflow.amount.toJSON()]).toEqual([
      { amount: "-100", currency: "EUR" },
      { amount: "100", currency: "EUR" },
    ]);
  });

  it("IMP-03@PoC FR 5, FR 10: refund candidates, newest credit first", async () => {
    const found = await inSpace(refunds, (q) => refundCandidates(q, refunds, REFUND));
    // 120 days after 10 January is 10 May.
    expect(found.map((c) => [n(c.outflow.transactionId), n(c.inflow.transactionId)])).toEqual([
      [1, 3],
      [1, 2],
    ]);
    const side = { accountId: ACCOUNT.a, description: null, free: true };
    expect(found[1]).toEqual({
      outflow: {
        ...side,
        transactionId: id(1),
        amount: expect.anything(),
        date: "2026-01-10",
        importBatchId: null,
        counterparty: "Крамниця  Альфа",
      },
      inflow: {
        ...side,
        transactionId: id(2),
        amount: expect.anything(),
        date: "2026-01-10",
        importBatchId: BATCH,
        counterparty: " крамниця альфа ",
      },
    });
    expect(found[1]!.outflow.amount.toJSON()).toEqual({ amount: "-50", currency: "EUR" });
    const one = await inSpace(refunds, (q) => refundCandidates(q, refunds, { ...REFUND, limit: 1 }));
    expect(one.map((c) => n(c.inflow.transactionId))).toEqual([3]);
  });

  it("IMP-03@PoC FR 5, FR 11: hold candidates, newest charge first", async () => {
    const found = await inSpace(holds, (q) => holdCandidates(q, holds, HOLD));
    // Within 10 days of the hold and 40 % of 100; operation 11 is a hold of its own, of 11 February.
    expect(found.map((c) => [n(c.hold.transactionId), n(c.charge.transactionId)])).toEqual([
      [11, 6],
      [1, 2],
      [11, 2],
      [1, 3],
    ]);
    const side = { accountId: ACCOUNT.a, free: true };
    expect(found[1]).toEqual({
      hold: {
        ...side,
        transactionId: id(1),
        amount: expect.anything(),
        date: "2026-02-10",
        importBatchId: null,
        counterparty: "Крамниця Тест",
        description: "Холд",
        text: "Крамниця Тест Холд",
        pending: true,
      },
      charge: {
        ...side,
        transactionId: id(2),
        amount: expect.anything(),
        date: "2026-02-20",
        importBatchId: BATCH,
        counterparty: " крамниця  тест ",
        description: null,
        text: " крамниця  тест  ",
        pending: false,
      },
    });
    expect(found[1]!.charge.amount.toJSON()).toEqual({ amount: "-140", currency: "EUR" });
    const one = await inSpace(holds, (q) => holdCandidates(q, holds, { ...HOLD, limit: 1 }));
    expect(one.map((c) => n(c.charge.transactionId))).toEqual([6]);
  });

  it("IMP-03@PoC FR 26: with `ids`, exactly the candidates that have one of them on a side, in the same order", async () => {
    const around = [
      { h: transfers, run: SEARCHES["transfer candidates with the refused ones"]!, ops: 25 },
      { h: refunds, run: SEARCHES["refund candidates"]!, ops: 20 },
      { h: holds, run: SEARCHES["hold candidates"]!, ops: 23 },
    ];
    for (const { h, run, ops } of around) {
      const all = await inSpace(h, (q) => run(q, h));
      const sets = [...Array.from({ length: ops }, (_, k) => [id(k + 1)]), [id(1), id(ops)], [id(777)]];
      for (const ids of sets) {
        const expected = all.filter((pair) =>
          Object.values(pair as object).some((side) => ids.includes(side?.transactionId)),
        );
        expect(await inSpace(h, (q) => run(q, h, ids)), `${ids}`).toEqual(expected);
      }
    }
  });
});
