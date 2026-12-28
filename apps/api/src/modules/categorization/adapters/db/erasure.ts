import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";

/**
 * Erasure of a space's categorization (NFR-12@PoC FR 3): the categories of its transactions, its category rules
 * (BUD-14 b) with the runs of «Застосувати до N наявних…», the derivations from history files (BUD-21 c) with the rejected suggestions (BUD-21 e) and the queue rows
 * (migrations/0002_queue.sql), in one transaction of the module's own role.
 */
export async function eraseHouseholdCategorization(
  db: ModuleDatabase,
  householdId: string,
): Promise<{ readonly transactionCategories: number; readonly jobs: number }> {
  return db.inHousehold(householdId, async (q) => {
    // The queue rows first, as a batch of jobs takes them (platform/queue/store.ts, `completeMany`).
    await q.query(`SELECT 1 FROM jobs WHERE household_id = $1 FOR UPDATE`, [householdId]);
    const rows = await q.query(`DELETE FROM transaction_categories WHERE household_id = $1`, [householdId]);
    // FIN-03 FR 11: what «Роз'єднати» takes off the bank's transactions (ids and versions only).
    await q.query(`DELETE FROM carried_categories WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM rules WHERE household_id = $1`, [householdId]);
    // BUD-14 FR 5, FR 6: the closed groups of rules to merge and the merges «Відмінити» could take back.
    await q.query(`DELETE FROM rule_merge_dismissals WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM rule_merges WHERE household_id = $1`, [householdId]);
    // BUD-14 FR 7: the runs of «Застосувати до N наявних…» (their records go with them).
    await q.query(`DELETE FROM rule_run_items WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM rule_runs WHERE household_id = $1`, [householdId]);
    // BUD-12 FR 14 (row D4, part 2): the runs of «Запам'ятати» of «До розбору» (ids, versions and counts).
    await q.query(`DELETE FROM review_rule_run_items WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM review_rule_runs WHERE household_id = $1`, [householdId]);
    // BUD-21 c: the derivations of rules from history files and their suggestions.
    await q.query(`DELETE FROM history_suggestions WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM history_derivations WHERE household_id = $1`, [householdId]);
    // BUD-21 FR 23 (row 237): the rejected suggestions (conditions and category only).
    await q.query(`DELETE FROM history_rejections WHERE household_id = $1`, [householdId]);
    // BUD-21@main-flows FR 11: the recorded acceptances (rule and run ids only).
    await q.query(`DELETE FROM history_acceptances WHERE household_id = $1`, [householdId]);
    const jobs = await q.query(`DELETE FROM jobs WHERE household_id = $1`, [householdId]);
    await q.query(`DELETE FROM outbox_events WHERE household_id = $1`, [householdId]);
    return { transactionCategories: rows.rowCount ?? 0, jobs: jobs.rowCount ?? 0 };
  });
}
