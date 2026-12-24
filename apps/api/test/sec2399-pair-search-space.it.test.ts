import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { ModuleQueryRunner } from "../src/platform/db/module-db.ts";
import { holdCandidates } from "../src/modules/transactions/adapters/db/hold-reads.ts";
import { refundCandidates } from "../src/modules/transactions/adapters/db/refund-reads.ts";
import { transferCandidates } from "../src/modules/transactions/adapters/db/store.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-03@PoC FR 1, FR 5 — the candidate searches of pairs name the space themselves: run by the database owner, whom the
 * row policy does not bind, they still give the pairs of the asked space only. Synthetic data only.
 */
let db: RealModulesDatabase;
beforeAll(async () => {
  db = await setupRealModules(2);
  await db.owner.query("SET search_path = transactions");
});
afterAll(async () => {
  await db?.close();
});

const SEARCHES: Record<string, (q: ModuleQueryRunner, h: string) => Promise<unknown[]>> = {
  transfer: (q, h) => transferCandidates(q, h, { windowDays: 3, sameCurrencyMinShare: "0.98", limit: 501 }),
  "transfer with the refused": (q, h) =>
    transferCandidates(q, h, {
      windowDays: 3,
      sameCurrencyMinShare: "0.98",
      limit: 501,
      includeRefused: true,
    }),
  refund: (q, h) => refundCandidates(q, h, { windowDays: 120, limit: 501 }),
  hold: (q, h) => holdCandidates(q, h, { windowDays: 10, maxShare: "0.4", limit: 501 }),
};

it.each(Object.keys(SEARCHES))("IMP-03@PoC FR 5: %s candidates of the asked space only", async (name) => {
  const [mine, other] = [randomUUID(), randomUUID()];
  const [a, b] = [randomUUID(), randomUUID()];
  for (const household of [mine, other])
    await db.owner.query(
      `INSERT INTO transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, status)
       SELECT $1, gen_random_uuid(), v.account, v.account, v.amount, 'EUR', DATE '2026-05-10', 'Крамниця', v.status
         FROM (VALUES ($2::uuid, -100, 'posted'), ($2::uuid, 100, 'posted'), ($3::uuid, 100, 'posted'),
                      ($2::uuid, -100, 'pending')) AS v (account, amount, status)`,
      [household, a, b],
    );
  const owner = db.owner as unknown as ModuleQueryRunner;
  expect(await SEARCHES[name]!(owner, mine)).toHaveLength(1);
  expect(await SEARCHES[name]!(owner, randomUUID())).toEqual([]);
});
