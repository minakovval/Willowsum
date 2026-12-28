import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAccountPayments, type AccountPayments } from "../src/modules/transactions/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-03@poc FR 5, security review of #2677: `AccountPayments.totalsIn` on a real PostgreSQL — one space, the accounts
 * asked for, only shown inflows of the dates, exact sums per currency. Every amount is synthetic.
 */
let db: RealModulesDatabase;
let payments: AccountPayments;

async function newSpace(): Promise<string> {
  const { householdId } = await householdSpaces(db).ensureFirstSpace({
    accountId: randomUUID(),
    displayName: "Олена Синтетична",
  });
  return householdId;
}

interface Row {
  readonly amount: string;
  readonly currency?: string;
  readonly date?: string;
  readonly hidden?: boolean;
  readonly mergedInto?: string;
}

async function row(householdId: string, accountId: string, r: Row): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO transactions.transactions
       (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, status, source, hidden,
        merged_into, updated_at, split_needs_review, version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'posted', 'manual', $8, $9, now(), false, 1)`,
    [
      householdId,
      id,
      accountId,
      randomUUID(),
      r.amount,
      r.currency ?? "EUR",
      r.date ?? "2026-11-05",
      r.hidden ?? false,
      r.mergedInto ?? null,
    ],
  );
  return id;
}

const totals = async (householdId: string, ids: readonly string[]) =>
  Object.fromEntries(
    [...(await payments.totalsIn(householdId, ids, "2026-11-01", "2026-11-30"))].map(([id, sums]) => [
      id,
      sums.map((m) => `${m.toDecimalString()} ${m.currency}`).sort(),
    ]),
  );

beforeAll(async () => {
  db = await setupRealModules(4);
  payments = createAccountPayments(db.databases.for("transactions"));
});

afterAll(async () => {
  await db?.close();
});

describe("security review of #2677: totalsIn", () => {
  it("BUD-03@poc FR 5: another space's payments are never summed, even with its account's id", async () => {
    const [mine, other] = [await newSpace(), await newSpace()];
    const account = randomUUID();
    await row(other, account, { amount: "700" });
    expect(await totals(mine, [account])).toEqual({});
    await row(mine, account, { amount: "100" });
    expect(await totals(mine, [account])).toEqual({ [account]: ["100 EUR"] });
  });

  it("BUD-03@poc FR 5: only the asked accounts' shown inflows of the dates, exact and per currency", async () => {
    const space = await newSpace();
    const [loan, foreign] = [randomUUID(), randomUUID()];
    const kept = await row(space, loan, { amount: "0.1", date: "2026-11-01" });
    await row(space, loan, { amount: "0.2", date: "2026-11-30" });
    await row(space, loan, { amount: "7", currency: "USD" });
    await row(space, loan, { amount: "-1000" });
    await row(space, loan, { amount: "2000", date: "2026-10-31" });
    await row(space, loan, { amount: "3000", date: "2026-12-01" });
    await row(space, loan, { amount: "4000", hidden: true });
    await row(space, loan, { amount: "5000", hidden: true, mergedInto: kept });
    await row(space, foreign, { amount: "6000" });
    expect(await totals(space, [loan])).toEqual({ [loan]: ["0.3 EUR", "7 USD"] });
    expect(await totals(space, [])).toEqual({});
  });
});
