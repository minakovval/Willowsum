import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createCategorizationCategoryUsage,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createOneSidedFlagging, createTransactionLookup } from "../src/modules/transactions/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Security review of #3027, round 1: flagging after an import and the category counts ask modules transactions and
 * categorization in opposite orders; neither may wait for the other's pool while it holds its own. Synthetic data only.
 */
let db: RealModulesDatabase;
let audit: AuditLog;

beforeAll(async () => {
  db = await setupRealModules(3);
  audit = createAuditLog(db.databases.for("audit"));
});
afterAll(async () => db?.close());

it("BUD-12@PoC FR 17: imports that flag released rows and category counts at once do not wait for each other's connections", async () => {
  const transactions = db.databases.for("transactions");
  const categorization = db.databases.for("categorization");
  const usage = createCategorizationCategoryUsage(categorization, createTransactionLookup(transactions));
  const categories = createTransactionCategories(categorization);
  const flagging = createOneSidedFlagging(transactions, {
    accounts: { postingAccount: async () => null },
    ledger: createLedger(db.databases.for("ledger")),
    audit,
    categorizedByHand: (householdId, ids) => categories.categorizedByHand(householdId, ids),
  });
  const work: Promise<unknown>[] = [];
  const seeded: { householdId: string; ids: string[]; category: string }[] = [];
  for (let s = 0; s < 2; s++) {
    const { householdId } = await householdSpaces(db).ensureFirstSpace({
      accountId: randomUUID(),
      displayName: "Synthetic",
    });
    const category = randomUUID();
    const { rows } = await db.owner.query<{ id: string }>(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, status, source, hidden,
          updated_at, split_needs_review, version, review)
       SELECT $1, gen_random_uuid(), $2, $2, -30.00, 'EUR', current_date - 5, 'posted', 'imported', false,
              now(), false, 2, NULL
         FROM generate_series(1, 60) RETURNING id`,
      [householdId, randomUUID()],
    );
    const ids = rows.map((r) => r.id);
    for (const id of ids) {
      await audit.record(householdId, {
        actor: { kind: "system" },
        channel: "system",
        entity: { type: "transactions.transaction", id },
        action: "update",
        changes: [{ field: "review", before: "queued", after: null, sensitive: false }],
      });
      await db.owner.query(
        `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
         VALUES ($1, $2, $3, 'rule')`,
        [householdId, id, category],
      );
    }
    seeded.push({ householdId, ids, category });
  }
  const started = Date.now();
  for (const { householdId, ids, category } of seeded) {
    for (let k = 0; k < 3; k++)
      work.push(
        flagging.flag(
          householdId,
          randomUUID(),
          ids
            .slice(k * 20, k * 20 + 20)
            .map((transactionId) => ({ transactionId, evidence: ["transfer-word"] })),
        ),
      );
    for (let k = 0; k < 4; k++)
      work.push(
        (async () => {
          for (let i = 0; i < 20; i++) await usage.transactions!(householdId, category);
        })(),
      );
  }
  const failed = (await Promise.allSettled(work)).filter((r) => r.status === "rejected");
  expect(failed.map((r) => String((r as PromiseRejectedResult).reason))).toEqual([]);
  // A wait for a connection is given up after 10 s; some waits end just before it.
  expect(Date.now() - started).toBeLessThan(8_000);
}, 60_000);
