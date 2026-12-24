import { randomUUID } from "node:crypto";
import type { ModuleQueryRunner } from "../src/platform/db/module-db.ts";
import type { RealModulesDatabase } from "./real-modules.ts";

/**
 * The tests of the pair searches (imp03-search-without-stats, fin03-duplicate-search-without-stats): a space written in
 * bulk, the plan of the statement a product function sends, and what that plan read. Synthetic data only.
 */

export interface PlanNode {
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  "Rows Removed by Join Filter"?: number;
  Plans?: PlanNode[];
}

/** Rows of `transactions` the plan read, whether it kept or dropped them, over all loops. */
export function rowsRead(node: PlanNode): number {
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
export function pairsDropped(node: PlanNode): number {
  const own = (node["Rows Removed by Join Filter"] ?? 0) * node["Actual Loops"];
  return (node.Plans ?? []).reduce((sum, child) => sum + pairsDropped(child), own);
}

/**
 * The plan of a statement `search` sends (the first one by default), run as the module's role under its row policy. The
 * statement is taken from the product function through a runner that records what it sends to the database, so the test
 * keeps no copy of the SQL.
 */
export async function explainSent(
  db: RealModulesDatabase,
  householdId: string,
  search: (q: ModuleQueryRunner) => Promise<unknown>,
  statement = 0,
): Promise<PlanNode> {
  return db.databases.for("transactions").inHousehold(householdId, async (q) => {
    const sent: { text: string; values: readonly unknown[] | undefined }[] = [];
    await search({
      query: async (text: string, values?: readonly unknown[]) => {
        sent.push({ text, values });
        return q.query(text, values as unknown[] | undefined);
      },
    } as unknown as ModuleQueryRunner);
    const { rows } = await q.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
      `EXPLAIN (ANALYZE, FORMAT JSON) ${sent[statement]!.text}`,
      sent[statement]!.values as unknown[],
    );
    return rows[0]!["QUERY PLAN"][0]!.Plan;
  });
}

/**
 * A space written in bulk: four accounts, 5 % credits, a tenth pending, 150 merchants over 3 years. `variety`: how many
 * different amounts the operations have; `batch`: the import batch of every tenth operation.
 */
export async function bulkSpace(
  db: RealModulesDatabase,
  operations: number,
  { variety = 40, batch }: { readonly variety?: number; readonly batch?: string } = {},
): Promise<string> {
  const householdId = randomUUID();
  const accounts = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await db.owner.query(
    `INSERT INTO transactions.transactions
       (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, description, status,
        source, import_batch_id)
     SELECT $1, gen_random_uuid(), ($2::uuid[])[1 + (abs(hashint4(i)) % 4)], gen_random_uuid(),
            CASE WHEN i % 20 = 0 THEN 10 + abs(hashint4(i * 7)) % $4::int ELSE -(10 + abs(hashint4(i * 13)) % $4::int) END,
            'EUR', DATE '2023-11-20' + (abs(hashint4(i * 3)) % 1090), 'Крамниця ' || (abs(hashint4(i * 5)) % 150),
            'Оплата ' || i, CASE WHEN abs(hashint4(i * 11)) % 10 = 0 THEN 'pending' ELSE 'posted' END,
            CASE WHEN $5::uuid IS NOT NULL AND i % 10 = 1 THEN 'imported' ELSE 'manual' END,
            CASE WHEN i % 10 = 1 THEN $5::uuid END
       FROM generate_series(1, $3::int) AS i`,
    [householdId, accounts, operations, variety, batch ?? null],
  );
  return householdId;
}
