import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expensesAround } from "../src/modules/transactions/adapters/index.ts";
import { createTransactionRuleInputs } from "../src/modules/transactions/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** BUD-14@main-flows FR 11: the query for neighbours names the space itself, also where the row policies do not act. */
let db: RealModulesDatabase;
beforeAll(async () => {
  db = await setupRealModules();
});
afterAll(async () => {
  await db?.close();
});

describe("BUD-14@main-flows FR 11: expenses around a row stay in their space", () => {
  it("BUD-14@main-flows AC27: another space's row of the same account id is no neighbour, without row policies too", async () => {
    const space = async () =>
      (
        await householdSpaces(db).ensureFirstSpace({
          accountId: randomUUID(),
          displayName: "Олена Синтетична",
        })
      ).householdId;
    const [mine, other] = [await space(), await space()];
    const accountId = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, source)
       VALUES ($1, $2, $3, $4, -10, 'EUR', '2026-05-10', 'Sklep A MADRID ES', 'imported')`,
      [other, randomUUID(), accountId, randomUUID()],
    );
    const at = { id: randomUUID(), accountId, date: "2026-05-10" };
    const inputs = createTransactionRuleInputs(db.databases.for("transactions"));
    expect((await inputs.around(other, [at], 45, 100)).get(at.id)).toHaveLength(1);
    expect((await inputs.around(mine, [at], 45, 100)).size).toBe(0);
    await db.owner.query("SET search_path = transactions");
    try {
      const owner = db.owner as unknown as Parameters<typeof expensesAround>[0];
      expect((await expensesAround(owner, other, [at], 45, 100)).size).toBe(1);
      expect((await expensesAround(owner, mine, [at], 45, 100)).size).toBe(0);
    } finally {
      await db.owner.query("RESET search_path");
    }
  });
});
