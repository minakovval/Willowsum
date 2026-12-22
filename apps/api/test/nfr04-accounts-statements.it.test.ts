import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTransferCandidates } from "../src/modules/transactions/index.ts";
import { createCardPaymentTransfers } from "../src/modules/transfer-matching/index.ts";
import { createCardAccounts } from "../src/wiring.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * NFR-04@accounts FR 1 on a real PostgreSQL: what «Нова транзакція» runs after its write (the card payments and the
 * one-sided transfers, with the accounts' cards read as main.ts wires it) sends the same number of SQL statements for a
 * space with 5 accounts and with 60 — and names the same cards as one read per account did. All data is synthetic.
 */
let db: RealModulesDatabase;

beforeAll(async () => {
  db = await setupRealModules();
});
afterAll(async () => db?.close());

async function account(household: string, kind: "current" | "credit-card"): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO accounts.accounts (household_id, id, kind, name, institution_key, opened_on)
     VALUES ($1, $2, $3, 'Синтетичний рахунок', '-', '2026-01-01')`,
    [household, id, kind],
  );
  return id;
}

/** A space of `count` current accounts, each with a credit that reads as a card's repayment. */
async function space(count: number): Promise<string> {
  const household = randomUUID();
  for (let k = 0; k < count; k++)
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
       VALUES ($1, $2, $3, $4, '10.00', 'EUR', '2026-10-01', 'Payment received - thank you')`,
      [household, randomUUID(), await account(household, "current"), randomUUID()],
    );
  return household;
}

/** The statements `markFor` sends for this space. */
async function statements(household: string): Promise<number> {
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  const cards = createCardAccounts(db.databases.for("accounts"));
  const run = createCardPaymentTransfers({
    candidates,
    texts: (householdId, ids) => candidates.pairingTexts(householdId, ids),
    rates: async (requests) => requests.map(() => null),
    cards,
    oneSided: {
      singles: (householdId, limit, after) => candidates.singles(householdId, limit, after),
      oneSided: (householdId, limit) => candidates.oneSided(householdId, limit),
      confirmed: (householdId, limit) => candidates.confirmed(householdId, limit),
      cards,
      flag: async () => 0,
      today: async () => "2026-10-20",
    },
    enabled: async () => true,
    mark: async () => {
      throw new Error("no pair in this data");
    },
  });
  // A first run opens the pools' connections; their setup is not counted.
  await run.markFor(household, randomUUID(), { transactionIds: [randomUUID()] });
  const spy = vi.spyOn(pg.Client.prototype, "query");
  try {
    await run.markFor(household, randomUUID(), { transactionIds: [randomUUID()] });
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

describe("what a create runs after its write", () => {
  it("NFR-04@accounts FR 1: the number of SQL statements does not grow with the accounts", async () => {
    const few = await statements(await space(5));
    const many = await statements(await space(60));
    expect(few).toBeGreaterThan(0);
    expect(many).toBe(few);
  });

  it("NFR-04@accounts FR 1: the cards read at once are the credit cards asked about, a merged one too", async () => {
    const household = randomUUID();
    const current = await account(household, "current");
    const card = await account(household, "credit-card");
    const merged = await account(household, "credit-card");
    const unasked = await account(household, "credit-card");
    await db.owner.query(`UPDATE accounts.accounts SET merged_into = $2 WHERE id = $1`, [merged, card]);
    const cards = createCardAccounts(db.databases.for("accounts"));
    const found = await cards(household, [current, card, merged, randomUUID()]);
    expect([...found].sort()).toEqual([card, merged].sort());
    expect(found.has(unasked)).toBe(false);
    expect(await cards(household, [])).toEqual(new Set());
  });
});
