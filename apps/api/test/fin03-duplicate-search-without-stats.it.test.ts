import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModuleQueryRunner } from "../src/platform/db/module-db.ts";
import { duplicateCandidates, transactionsTx } from "../src/modules/transactions/adapters/db/store.ts";
import { bulkSpace, explainSent, pairsDropped, rowsRead } from "./pair-search-plan.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * FIN-03@PoC FR 12, FIN-03@main-flows FR 5, IMP-04@main-flows AC12 (#2398) — the search of possible duplicates on a real
 * PostgreSQL: it stays fast when the planner has no statistics of the space's rows (a first large import before
 * autovacuum), and gives the same pairs in the same order. Synthetic data only.
 */
let db: RealModulesDatabase;

beforeAll(async () => {
  db = await setupRealModules(2);
  // No statistics unless a test runs ANALYZE itself.
  await db.owner.query("ALTER TABLE transactions.transactions SET (autovacuum_enabled = false)");
  await db.owner.query("ALTER TABLE transactions.doubtful_pairs SET (autovacuum_enabled = false)");
});

afterAll(async () => {
  await db?.close();
});

const WINDOW = 3;
const BATCH = "00000000-0000-4000-8000-000000000800";

const search = (q: ModuleQueryRunner, householdId: string, importBatchId?: string, limit = 501) =>
  duplicateCandidates(q, householdId, {
    windowDays: WINDOW,
    limit,
    ...(importBatchId && { importBatchId }),
  });

const inSpace = <T>(h: string, work: (q: ModuleQueryRunner) => Promise<T>) =>
  db.databases.for("transactions").inHousehold(h, work);

const OPERATIONS = 3_000;
/** One read of the space's rows is 3 000; reading the space again for each operation is millions. */
const AT_MOST = 3 * OPERATIONS;
/** Every operation against every other of its account and amount is 27 000 pairs, with three amounts 350 000. */
const PAIRS_AT_MOST = 3 * OPERATIONS;

/** Stored doubtful pairs (IMP-04@main-flows AC12) over operations of the space, in the batch. */
async function storeDoubts(householdId: string): Promise<void> {
  await db.owner.query(
    `INSERT INTO transactions.doubtful_pairs (household_id, first_id, second_id, reason, import_batch_id)
     SELECT $1, id, next_id, 'date', $2
       FROM (SELECT id, lead(id) OVER (ORDER BY id) AS next_id, row_number() OVER (ORDER BY id) AS n
               FROM transactions.transactions WHERE household_id = $1) AS t
      WHERE n % 2 = 1 AND n < 200`,
    [householdId, BATCH],
  );
}

/** The plans of one space: the search without and with a batch, its stored pairs, and the check before a hiding. */
async function expectBounded(householdId: string): Promise<void> {
  for (const batch of [undefined, BATCH]) {
    expect((await inSpace(householdId, (q) => search(q, householdId, batch))).length).toBeGreaterThan(0);
    // The search, the stored pairs and their operations.
    for (const statement of [0, 1, 2]) {
      const plan = await explainSent(db, householdId, (q) => search(q, householdId, batch), statement);
      expect(rowsRead(plan), `statement ${statement}, batch ${batch}`).toBeLessThanOrEqual(AT_MOST);
      expect(pairsDropped(plan), `statement ${statement}, batch ${batch}`).toBeLessThanOrEqual(PAIRS_AT_MOST);
    }
  }
  const [pair] = await inSpace(householdId, (q) => search(q, householdId));
  const one = pair!.first.transactionId;
  const hiding = (q: ModuleQueryRunner) =>
    transactionsTx(q).duplicatesForHiding(householdId, one, "", WINDOW);
  expect((await inSpace(householdId, hiding)).length).toBeGreaterThan(0);
  expect(rowsRead(await explainSent(db, householdId, hiding))).toBeLessThanOrEqual(AT_MOST);
}

describe("FIN-03@PoC FR 12: the duplicate search reads the space once after a bulk write without fresh statistics", () => {
  const space = async (variety?: number) => {
    const h = await bulkSpace(db, OPERATIONS, { batch: BATCH, ...(variety && { variety }) });
    await storeDoubts(h);
    return h;
  };

  describe("state A: no statistics at all", () => {
    let usual: string;
    let repeated: string;
    beforeAll(async () => {
      usual = await space();
      repeated = await space(3);
    });
    it("FIN-03@main-flows FR 5, IMP-04@main-flows AC12: with and without a batch", () =>
      expectBounded(usual));
    it("FIN-03@PoC FR 12: many operations of one amount on an account", () => expectBounded(repeated));
  });

  describe("state C: statistics taken before the space was written", () => {
    let usual: string;
    let repeated: string;
    beforeAll(async () => {
      await db.owner.query("ANALYZE transactions.transactions");
      await db.owner.query("ANALYZE transactions.doubtful_pairs");
      usual = await space();
      repeated = await space(3);
    });
    it("FIN-03@main-flows FR 5, IMP-04@main-flows AC12: with and without a batch", () =>
      expectBounded(usual));
    it("FIN-03@PoC FR 12: many operations of one amount on an account", () => expectBounded(repeated));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The result of the search.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACCOUNT = { a: id(901), b: id(902) };
const OTHER_BATCH = id(801);

interface Op {
  n: number;
  amount: string;
  date: string;
  account?: keyof typeof ACCOUNT;
  currency?: string;
  hidden?: boolean;
  transfer?: boolean;
  pending?: boolean;
  batch?: string;
  /** The imported file of the batch (`import_file_id`, with the row `n`). */
  file?: string;
}

async function write(householdId: string, ops: readonly Op[]): Promise<void> {
  for (const op of ops) {
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, status, hidden, transfer_id,
          source, import_batch_id, import_file_id, import_row)
       VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        householdId,
        id(op.n),
        ACCOUNT[op.account ?? "a"],
        op.amount,
        op.currency ?? "EUR",
        op.date,
        op.pending ? "pending" : "posted",
        op.hidden ?? false,
        op.transfer ? randomUUID() : null,
        op.batch ? "imported" : "manual",
        op.batch ?? null,
        op.file ?? null,
        op.file ? op.n : null,
      ],
    );
  }
}

const n = (transactionId: string) => Number(transactionId.slice(-12));

describe("FIN-03@PoC FR 12: the possible duplicates, their order and limit", () => {
  let mine: string;

  beforeAll(async () => {
    mine = randomUUID();
    await write(mine, [
      // Three of one day and two later ones: the earlier date, then the smaller id, is the first of a pair.
      { n: 2, amount: "-10", date: "2026-05-10", batch: BATCH },
      { n: 1, amount: "-10", date: "2026-05-10", pending: true },
      { n: 3, amount: "-10", date: "2026-05-13" },
      { n: 4, amount: "-10", date: "2026-05-17" },
      { n: 5, amount: "-10", date: "2026-05-21", batch: OTHER_BATCH },
      // Another account, currency or amount.
      { n: 6, amount: "-10", date: "2026-05-10", account: "b" },
      { n: 7, amount: "-10", date: "2026-05-10", currency: "UAH" },
      { n: 8, amount: "-10.01", date: "2026-05-10" },
      { n: 9, amount: "10", date: "2026-05-10" },
      // Hidden or a side of a transfer.
      { n: 10, amount: "-10", date: "2026-05-10", hidden: true },
      { n: 11, amount: "-10", date: "2026-05-10", transfer: true },
      // A later pair; the newer date has the smaller id.
      { n: 13, amount: "25", date: "2026-05-30" },
      { n: 12, amount: "25", date: "2026-06-01", batch: BATCH },
      // «Не дубль».
      { n: 14, amount: "-7", date: "2026-04-01" },
      { n: 15, amount: "-7", date: "2026-04-01" },
      // Stored doubtful pairs: two amounts; and one the search finds too.
      { n: 16, amount: "-9.99", date: "2026-06-05" },
      { n: 17, amount: "-10.99", date: "2026-06-05", batch: BATCH },
    ]);
    await db.owner.query(
      `INSERT INTO transactions.duplicate_dismissals (household_id, first_id, second_id) VALUES ($1, $2, $3)`,
      [mine, id(14), id(15)],
    );
    await db.owner.query(
      `INSERT INTO transactions.doubtful_pairs
         (household_id, first_id, second_id, reason, amount_difference, import_batch_id)
       VALUES ($1, $2, $3, 'amount', -1, $4), ($1, $5, $6, 'date', NULL, $4)`,
      [mine, id(16), id(17), BATCH, id(12), id(13)],
    );
    // The same ids in another space stay there.
    await write(randomUUID(), [
      { n: 1, amount: "-10", date: "2026-05-10" },
      { n: 30, amount: "-10", date: "2026-05-10" },
    ]);
  });

  const pairs = async (importBatchId?: string, limit?: number) =>
    (await inSpace(mine, (q) => search(q, mine, importBatchId, limit))).map((p) => [
      n(p.first.transactionId),
      n(p.second.transactionId),
      ...(p.doubt ? [p.doubt.reason] : []),
    ]);

  it("FIN-03@PoC FR 12, IMP-04@main-flows AC12: newest first, the window of days, with the stored pairs", async () => {
    expect(await pairs()).toEqual([
      [16, 17, "amount"],
      [13, 12],
      [1, 3],
      [2, 3],
      [1, 2],
    ]);
  });

  it("FIN-03@main-flows FR 5: with a batch, the pairs with a side of the batch — the first or the second", async () => {
    expect(await pairs(BATCH)).toEqual([
      [16, 17, "amount"],
      [13, 12],
      [2, 3],
      [1, 2],
    ]);
    // A stored pair the search does not find in this batch is listed as stored.
    expect(await pairs(OTHER_BATCH)).toEqual([]);
  });

  it("FIN-03@PoC FR 12: at most `limit` pairs, the sides as written", async () => {
    expect(await pairs(undefined, 3)).toEqual([
      [16, 17, "amount"],
      [13, 12],
      [1, 3],
    ]);
    const [, found] = await inSpace(mine, (q) => search(q, mine, undefined, 2));
    const side = { accountId: ACCOUNT.a, amount: expect.anything(), counterparty: null, description: null };
    expect(found).toEqual({
      first: { ...side, transactionId: id(13), date: "2026-05-30" },
      second: { ...side, transactionId: id(12), date: "2026-06-01" },
    });
    expect(found!.first.amount.toJSON()).toEqual({ amount: "25", currency: "EUR" });
  });

  it("FIN-03@PoC FR 12: before a hiding, the pairs of one operation on either side, earliest first", async () => {
    const of = async (k: number) =>
      (await inSpace(mine, (q) => transactionsTx(q).duplicatesForHiding(mine, id(k), "", WINDOW))).map(
        (p) => [n(p.first.transactionId), p.first.source, n(p.second.transactionId), p.second.source],
      );
    expect(await of(2)).toEqual([
      [1, "manual", 2, "imported"],
      [2, "imported", 3, "manual"],
    ]);
    expect(await of(3)).toEqual([
      [1, "manual", 3, "manual"],
      [2, "imported", 3, "manual"],
    ]);
    // Alone, hidden, a side of a transfer, «Не дубль», unknown.
    for (const k of [4, 6, 10, 11, 14, 777]) expect(await of(k)).toEqual([]);
  });

  it("FIN-03@PoC FR 12: run by the database owner, the pairs of the asked space only", async () => {
    await db.owner.query("SET search_path = transactions");
    const owner = db.owner as unknown as ModuleQueryRunner;
    expect((await search(owner, mine)).length).toBe(5);
    expect(await search(owner, randomUUID())).toEqual([]);
    expect(await transactionsTx(owner).duplicatesForHiding(randomUUID(), id(1), "", WINDOW)).toEqual([]);
    await db.owner.query("RESET search_path");
  });

  it("FIN-03@PoC FR 12: run by the database owner, what another space holds of the same ids changes nothing", async () => {
    const other = randomUUID();
    const op = { amount: "-3", date: "2026-05-10" };
    await write(
      other,
      [1, 2, 3, 4, 10, 16, 17].map((k) => ({ ...op, n: k })),
    );
    // Here «Не дубль» and stored pairs of operations that are a pair, or are not one, in `mine`.
    await db.owner.query(
      `INSERT INTO transactions.duplicate_dismissals (household_id, first_id, second_id) VALUES ($1, $2, $3), ($1, $4, $5)`,
      [other, id(1), id(2), id(16), id(17)],
    );
    await db.owner.query(
      `INSERT INTO transactions.doubtful_pairs (household_id, first_id, second_id, reason, import_batch_id)
       VALUES ($1, $2, $3, 'date', $6), ($4, $5, $7, 'date', $6)`,
      [other, id(3), id(4), mine, id(10), BATCH, id(16)],
    );
    await db.owner.query("SET search_path = transactions");
    try {
      const owner = db.owner as unknown as ModuleQueryRunner;
      const found = (await search(owner, mine)).map((p) => [
        n(p.first.transactionId),
        n(p.second.transactionId),
      ]);
      expect(found).toEqual([
        [16, 17],
        [13, 12],
        [1, 3],
        [2, 3],
        [1, 2],
      ]);
      expect(await transactionsTx(owner).duplicatesForHiding(mine, id(2), "", WINDOW)).toHaveLength(2);
    } finally {
      await db.owner.query("RESET search_path");
    }
  });

  it("IMP-04@main-flows AC12: the stored pairs by their newer date, then the ids; `limit` keeps the newest", async () => {
    const h = randomUUID();
    await write(h, [
      { n: 41, amount: "-1", date: "2026-03-01" },
      { n: 42, amount: "-2", date: "2026-03-09" },
      { n: 43, amount: "-3", date: "2026-03-05" },
      { n: 44, amount: "-4", date: "2026-03-05" },
      { n: 45, amount: "-5", date: "2026-03-20" },
      { n: 46, amount: "-6", date: "2026-03-02" },
      { n: 47, amount: "-7", date: "2026-03-30", hidden: true },
    ]);
    await db.owner.query(
      `INSERT INTO transactions.doubtful_pairs (household_id, first_id, second_id, reason, import_batch_id)
       SELECT $1, f, s, 'date', $2 FROM unnest($3::uuid[], $4::uuid[]) AS p (f, s)`,
      [h, BATCH, [43, 41, 41, 41, 45, 41].map(id), [44, 44, 42, 43, 46, 47].map(id)],
    );
    const stored = async (limit?: number) =>
      (await inSpace(h, (q) => search(q, h, undefined, limit))).map((p) => [
        n(p.first.transactionId),
        n(p.second.transactionId),
      ]);
    const all = [
      [45, 46],
      [41, 42],
      [41, 43],
      [41, 44],
      [43, 44],
    ];
    expect(await stored()).toEqual(all);
    expect(await stored(2)).toEqual(all.slice(0, 2));
  });
});

describe("FIN-03@main-flows FR 5: two operations of one imported file in the same state are no possible duplicate", () => {
  const FILE = id(701);
  const OTHER_FILE = id(702);
  const pairsOf = async (h: string, batch?: string) =>
    (await inSpace(h, (q) => search(q, h, batch)))
      .map((p) => [n(p.first.transactionId), n(p.second.transactionId)])
      .sort(([a, b], [c, d]) => a! - c! || b! - d!);
  const row = (no: number, date: string, file?: string): Op => ({
    n: no,
    amount: "-85",
    date,
    ...(file && { batch: BATCH, file }),
  });
  const spaceOf = async (...ops: Op[]) => {
    const h = randomUUID();
    await write(h, ops);
    return h;
  };

  it("FIN-03@main-flows AC16: two like rows of one file a day apart are no pair — neither in the list, nor for the import's result, nor before a hiding", async () => {
    const h = await spaceOf(row(1, "2025-11-03", FILE), row(2, "2025-11-04", FILE));
    expect(await pairsOf(h)).toEqual([]);
    expect(await pairsOf(h, BATCH)).toEqual([]);
    expect(await inSpace(h, (q) => transactionsTx(q).duplicatesForHiding(h, id(1), "", WINDOW))).toEqual([]);
  });

  it("FIN-03@main-flows AC20: two rows of one file, one «Очікує» and one posted, are a pair, also for the import's result", async () => {
    const h = await spaceOf({ ...row(1, "2025-11-03", FILE), pending: true }, row(2, "2025-11-04", FILE));
    expect(await pairsOf(h)).toEqual([[1, 2]]);
    expect(await pairsOf(h, BATCH)).toEqual([[1, 2]]);
  });

  it("FIN-03@main-flows AC16: two «Очікує» rows of one file are no pair", async () => {
    const h = await spaceOf(
      { ...row(1, "2025-11-03", FILE), pending: true },
      { ...row(2, "2025-11-04", FILE), pending: true },
    );
    expect(await pairsOf(h)).toEqual([]);
    expect(await pairsOf(h, BATCH)).toEqual([]);
  });

  it("FIN-03@main-flows AC17: the same rows of two files of one import are a pair, also for the import's result", async () => {
    const h = await spaceOf(row(1, "2025-11-03", FILE), row(2, "2025-11-04", OTHER_FILE));
    expect(await pairsOf(h)).toEqual([[1, 2]]);
    expect(await pairsOf(h, BATCH)).toEqual([[1, 2]]);
  });

  it("FIN-03@main-flows AC18: a row of a file and a manual one are a pair; so are two manual ones", async () => {
    expect(await pairsOf(await spaceOf(row(1, "2025-11-03"), row(2, "2025-11-04", FILE)))).toEqual([[1, 2]]);
    expect(await pairsOf(await spaceOf(row(1, "2025-11-03"), row(2, "2025-11-04")))).toEqual([[1, 2]]);
  });

  it("FIN-03@main-flows AC16, AC17: of two rows of one file and one of another only the pairs across files; another space stays unseen", async () => {
    const mine = await spaceOf(
      row(1, "2025-11-03", FILE),
      row(2, "2025-11-03", FILE),
      row(3, "2025-11-04", OTHER_FILE),
    );
    const other = await spaceOf(row(4, "2025-11-03", OTHER_FILE));
    expect(await pairsOf(mine)).toEqual([
      [1, 3],
      [2, 3],
    ]);
    expect(await pairsOf(other)).toEqual([]);
  });
});
