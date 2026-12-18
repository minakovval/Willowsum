import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accountNames } from "../src/modules/accounts/adapters/index.ts";
import { shownByKeys } from "../src/modules/merchants/application/index.ts";
import { merchantsTx } from "../src/modules/merchants/adapters/index.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * SEC #1526 (FIN-03@accounts FR 13): the batched name reads of the transactions list bind the space in their own SQL, not
 * only through the row policy. Run on the superuser owner (it bypasses the policy), so a query that drops
 * `household_id = $1` would return another space's account or merchant name. Names and ids are synthetic.
 */
let db: RealModulesDatabase;
const mine = randomUUID();
const theirs = randomUUID();

async function seedAccount(householdId: string, name: string): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO accounts.accounts (household_id, id, kind, name, institution_name, institution_country, institution_key,
       number_last4, opened_on, status, closed_on)
     VALUES ($1, $2, 'current', $3, 'ПУМБ', 'UA', 'ua пумб', NULL, '2026-01-01', 'active', NULL)`,
    [householdId, id, name],
  );
  return id;
}

beforeAll(async () => {
  db = await setupRealModules();
  // The owner sees every space: only the query's own `household_id = $1` keeps another space out.
  await db.owner.query(`SET search_path TO accounts, merchants, public`);
});
afterAll(async () => {
  await db?.close();
});

describe("SEC #1526: the list's name reads are bound to the space in SQL (defence in depth below the row policy)", () => {
  it("SEC #1526: accountNames gives no name for another space's account id, even without the row policy", async () => {
    const own = await seedAccount(mine, "Мій синтетичний");
    const foreign = await seedAccount(theirs, "Чужий синтетичний");
    const names = await accountNames(db.owner, mine, [own, foreign]);
    expect([...names]).toEqual([[own, "Мій синтетичний"]]);
  });

  it("SEC #1526: shownByKeys gives no merchant of another space for the same key, even without the row policy", async () => {
    const key = `sec1526-${randomUUID()}`;
    await db.owner.query(
      `INSERT INTO merchants.merchants (household_id, match_key, name) VALUES ($1, $2, $3)`,
      [theirs, key, "Чужий мерчант"],
    );
    const shown = await shownByKeys(
      merchantsTx({ query: db.owner.query.bind(db.owner), householdId: mine }),
      mine,
      [key],
    );
    expect(shown.size).toBe(0);
  });
});
