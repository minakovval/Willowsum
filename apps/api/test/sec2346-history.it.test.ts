import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  recurringBreaks,
  recurringHasTransactions,
  recurringWindowHistory,
} from "../src/modules/transactions/adapters/index.ts";
import { createTransactionHistory } from "../src/modules/transactions/index.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Security review of PR #2346 (BUD-07@poc AC9, EC6): the three new reads of `TransactionHistory` asked with the ids of
 * another space — through the port (row-level security) and as the table's owner (the query's own scope). Synthetic data.
 */
let db: RealModulesDatabase;
const [mine, theirs, empty] = [randomUUID(), randomUUID(), randomUUID()];
const [myAccount, theirAccount] = [randomUUID(), randomUUID()];
const shown: string[] = [];

async function seed(
  householdId: string,
  accountId: string,
  day: string,
  extra: Record<string, unknown> = {},
) {
  const row: Record<string, unknown> = {
    id: randomUUID(),
    household_id: householdId,
    account_id: accountId,
    subaccount_id: randomUUID(),
    amount: "-9.99",
    currency: "EUR",
    occurred_on: day,
    counterparty: "Synth Stream",
    ...extra,
  };
  const names = Object.keys(row);
  await db.owner.query(
    `INSERT INTO transactions.transactions (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
    names.map((n) => row[n]),
  );
  return row["id"] as string;
}

beforeAll(async () => {
  db = await setupRealModules(6);
  for (const day of ["2025-05-14", "2025-06-14"]) shown.push(await seed(mine, myAccount, day));
  await seed(mine, myAccount, "2025-06-15", { hidden: true });
  await seed(mine, myAccount, "2025-06-14", { transfer_id: randomUUID() });
  await seed(mine, myAccount, "2025-07-14", { merged_into: shown[0] });
  await seed(theirs, theirAccount, "2025-03-01");
  // The same account id in another space: only the space tells the rows apart.
  await seed(theirs, myAccount, "2025-06-20");
});
afterAll(async () => {
  await db?.close();
});

const window = (accountId: string) => ({ accountId, from: "2025-01-01", to: "2025-12-31" });
const windows = [window(myAccount), window(theirAccount)];
const breaksQuery = { to: "2026-11-16", gapDays: 35, limit: 100 };
const days = { from: "2025-01-01", to: "2026-11-16" };
const myBreaks = [{ accountId: myAccount, after: "2025-06-15", until: null, dense: true }];

describe("BUD-07@poc AC9: the reads of old history never cross the space", () => {
  it("BUD-07@poc AC9: through the port — own breaks, own shown charges, own existence only", async () => {
    const port = createTransactionHistory(db.databases.for("transactions"));
    expect(await port.breaks(mine, breaksQuery)).toEqual(myBreaks);
    expect(await port.breaks(empty, breaksQuery)).toEqual([]);
    const own = await port.chargesInWindows(mine, { windows, limit: 100 });
    expect(own.map((c) => c.id).sort()).toEqual([...shown].sort());
    expect(await port.chargesInWindows(empty, { windows, limit: 100 })).toEqual([]);
    expect(await port.hasTransactions(mine, days)).toBe(true);
    expect(await port.hasTransactions(empty, days)).toBe(false);
  });

  it("BUD-07@poc AC9: without row-level security the queries are still scoped to the space", async () => {
    const client = db.owner;
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL search_path TO transactions");
      const q = client as unknown as Parameters<typeof recurringBreaks>[0];
      expect(await recurringBreaks(q, mine, breaksQuery)).toEqual(myBreaks);
      const own = await recurringWindowHistory(q, mine, { windows, limit: 100 });
      expect(own.map((c) => c.id).sort()).toEqual([...shown].sort());
      expect(await recurringHasTransactions(q, empty, days)).toBe(false);
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
