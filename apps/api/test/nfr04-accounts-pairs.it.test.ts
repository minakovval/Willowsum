import { randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTransferCandidates } from "../src/modules/transactions/index.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * NFR-04@accounts FR 1 and its business rule «results never change for speed», on a real PostgreSQL: the candidate pairs
 * found newest days first are exactly those of one search over all outflows and all inflows of the space — the same
 * pairs, order, amounts and limit. The whole search is written here as the reference and run by the database's owner.
 * All data is synthetic and drawn from a fixed seed.
 */
const WHOLE_SEARCH = `
  SELECT o.id AS out, i.id AS inn, o.amount::text AS out_amount, i.amount::text AS in_amount,
         o.occurred_on::text AS out_date, i.occurred_on::text AS in_date
    FROM transactions.transactions o
    JOIN transactions.transactions i ON i.household_id = o.household_id
   WHERE o.household_id = $1 AND o.amount < 0 AND i.amount > 0
     AND (i.account_id <> o.account_id OR i.currency <> o.currency)
     AND o.status = 'posted' AND i.status = 'posted' AND NOT o.hidden AND NOT i.hidden
     AND o.split_mode IS NULL AND i.split_mode IS NULL
     AND o.transfer_id IS NULL AND i.transfer_id IS NULL
     AND o.one_sided IS DISTINCT FROM 'marked' AND i.one_sided IS DISTINCT FROM 'marked'
     AND i.occurred_on BETWEEN o.occurred_on - 3 AND o.occurred_on + 3
     AND (i.currency <> o.currency OR (i.amount <= -o.amount AND i.amount >= -o.amount * 0.98))
     AND NOT EXISTS (SELECT 1 FROM transactions.transfer_dismissals d
                      WHERE d.household_id = o.household_id AND d.outflow_id = o.id AND d.inflow_id = i.id)
   ORDER BY least(o.occurred_on, i.occurred_on) DESC, o.id, i.id
   LIMIT $2`;

const NEWEST = Date.parse("2026-10-20T00:00:00Z");
const dayBefore = (n: number) => new Date(NEWEST - n * 86_400_000).toISOString().slice(0, 10);

let db: RealModulesDatabase;

beforeAll(async () => {
  db = await setupRealModules();
});
afterAll(async () => db?.close());

interface Line {
  readonly account: string;
  readonly amount: string;
  readonly currency?: string;
  /** Days before the newest date. */
  readonly ago: number;
}

async function add(household: string, line: Line): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO transactions.transactions
       (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'Синтетичний рядок')`,
    [household, id, line.account, randomUUID(), line.amount, line.currency ?? "EUR", dayBefore(line.ago)],
  );
  return id;
}

/** Both searches for one limit; returns the number of pairs. */
async function same(household: string, limit: number): Promise<number> {
  const found = await createTransferCandidates(db.databases.for("transactions")).candidatePairs(household, {
    windowDays: 3,
    sameCurrencyMinShare: "0.98",
    limit,
  });
  const { rows } = await db.owner.query<Record<string, string>>(WHOLE_SEARCH, [household, limit]);
  expect(
    found.map((p) => [
      p.outflow.transactionId,
      p.inflow.transactionId,
      new Decimal(p.outflow.amount.toDecimalString()).toFixed(2),
      new Decimal(p.inflow.amount.toDecimalString()).toFixed(2),
      p.outflow.date,
      p.inflow.date,
    ]),
    `limit ${limit}`,
  ).toEqual(
    rows.map((r) => [
      r["out"],
      r["inn"],
      new Decimal(r["out_amount"]!).toFixed(2),
      new Decimal(r["in_amount"]!).toFixed(2),
      r["out_date"],
      r["in_date"],
    ]),
  );
  return found.length;
}

/** A fixed pseudo-random sequence (mulberry32). */
function random(seed: number) {
  let a = seed;
  return (n: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

describe("candidate pairs of transfers, newest days first", () => {
  it("NFR-04@accounts FR 1: pairs on the borders of every looked-at span keep the whole search's order", async () => {
    const household = randomUUID();
    const [a, b] = [randomUUID(), randomUUID()];
    // The newest line pairs with nothing: the spans are counted from it.
    await add(household, { account: a, amount: "-0.01", ago: 0 });
    let n = 0;
    for (const border of [7, 28, 112, 900])
      for (const [out, inn] of [
        [-1, -1],
        [0, 0],
        [1, 1],
        [1, -2],
        [-2, 1],
        [3, 0],
        [0, 3],
      ] as const) {
        const amount = `${100 + n++}.00`;
        await add(household, { account: a, amount: `-${amount}`, ago: border + out });
        await add(household, { account: b, amount, ago: border + inn });
      }
    for (const limit of [1, 2, 3, 6, 7, 8, 13, 20, 27, 34, 35, 36, 501]) await same(household, limit);
    expect(await same(household, 501)).toBeGreaterThanOrEqual(35);
  });

  it("NFR-04@accounts FR 1: varied data — equal amounts, currencies, the fee share, dismissed pairs, many candidates", async () => {
    for (const [seed, days, lines] of [
      [1, 10, 120],
      [2, 90, 300],
      [3, 1000, 400],
      [4, 1000, 40],
    ] as const) {
      const household = randomUUID();
      const next = random(seed);
      const accounts = [randomUUID(), randomUUID(), randomUUID()];
      for (let k = 0; k < lines; k++) {
        const sign = next(2) === 0 ? "-" : "";
        // Equal amounts, the fee share's edges (98 of 100), more than the debit, and another currency.
        const amount = ["100.00", "98.00", "97.99", "100.01", "250.00"][next(5)]!;
        await add(household, {
          account: accounts[next(3)]!,
          amount: `${sign}${amount}`,
          currency: next(5) === 0 ? "UAH" : "EUR",
          ago: next(days),
        });
      }
      const { rows } = await db.owner.query<{ out: string; inn: string }>(WHOLE_SEARCH, [household, 1000]);
      for (const pair of rows.filter((_, k) => k % 5 === 0))
        await db.owner.query(
          `INSERT INTO transactions.transfer_dismissals (household_id, outflow_id, inflow_id) VALUES ($1, $2, $3)`,
          [household, pair.out, pair.inn],
        );
      for (const limit of [1, 5, 37, 501]) await same(household, limit);
    }
  });

  it("NFR-04@accounts FR 1: a space without transactions, or without a pair, has none", async () => {
    const household = randomUUID();
    expect(await same(household, 501)).toBe(0);
    await add(household, { account: randomUUID(), amount: "-5.00", ago: 0 });
    expect(await same(household, 501)).toBe(0);
  });
});
