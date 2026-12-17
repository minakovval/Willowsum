import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { MergePort, MergeRecord, MergeTx, RepointedRule, StoredRule } from "../../application/index.ts";
import { fromJson, rulesTx, toJson, type StoredCondition } from "./rules.ts";

/**
 * The closed groups and the merges of category rules through the module's own role (migrations/0014_rule_merge.sql).
 * The row policy binds the space; SQL filters it too. A merge keeps the rules it replaced as JSON.
 */
interface SnapshotRule {
  id: string;
  position: number;
  conditions: StoredCondition[];
  accountIds: string[];
  categoryId: string;
  enabled: boolean;
  tags: string[];
  version: number;
  createdAt: string | null;
  origin: "history" | null;
}

interface Snapshot {
  kind: MergeRecord["kind"];
  before: SnapshotRule[];
  orderBefore: string[];
  orderAfter: string[];
  keptRuleId: string;
  keptVersionAfter: number;
  keptContentAfter?: string;
  repointed?: RepointedRule[];
}

/** At most this many merges are kept per space: only the latest can be taken back in practice. */
const MERGES_KEPT = 20;

const toSnapshot = (r: StoredRule): SnapshotRule => ({
  id: r.id,
  position: r.position,
  conditions: toJson(r.conditions),
  accountIds: [...r.accountIds],
  categoryId: r.categoryId,
  enabled: r.enabled,
  tags: [...r.tags],
  version: r.version,
  createdAt: r.createdAt ?? null,
  origin: r.origin ?? null,
});

const fromSnapshot = (r: SnapshotRule): StoredRule => ({
  id: r.id,
  position: r.position,
  conditions: fromJson(r.conditions),
  accountIds: r.accountIds,
  categoryId: r.categoryId,
  enabled: r.enabled,
  tags: r.tags,
  version: r.version,
  ...(r.createdAt === null ? {} : { createdAt: r.createdAt }),
  origin: r.origin,
});

export function mergePort(q: HouseholdQueryRunner): MergePort {
  return {
    async dismissals(householdId) {
      const { rows } = await q.query<{ group_key: string; signature: string }>(
        `SELECT group_key, signature FROM rule_merge_dismissals WHERE household_id = $1`,
        [householdId],
      );
      return new Map(rows.map((r) => [r.group_key, r.signature]));
    },
    async saveDismissal(householdId, key, ruleIds, signature) {
      await q.query(
        `INSERT INTO rule_merge_dismissals (household_id, group_key, rule_ids, signature)
         VALUES ($1, $2, $3::uuid[], $4)
         ON CONFLICT (household_id, group_key)
         DO UPDATE SET rule_ids = EXCLUDED.rule_ids, signature = EXCLUDED.signature, created_at = now()`,
        [householdId, key, ruleIds, signature],
      );
    },
    async pruneDismissals(householdId, liveRuleIds) {
      await q.query(
        `DELETE FROM rule_merge_dismissals WHERE household_id = $1 AND NOT (rule_ids <@ $2::uuid[])`,
        [householdId, liveRuleIds],
      );
    },
    async repoint(householdId, fromId, toId, limit) {
      const named = async (column: "rule_id" | "tag_rule_id") => {
        const { rows } = await q.query<{ transaction_id: string }>(
          `UPDATE transaction_categories SET ${column} = $3 WHERE household_id = $1 AND ${column} = $2
           RETURNING transaction_id`,
          [householdId, fromId, toId],
        );
        return rows.map((r) => r.transaction_id);
      };
      const categoryTransactions = await named("rule_id");
      const tagTransactions = await named("tag_rule_id");
      return {
        categoryTransactions: categoryTransactions.slice(0, limit),
        tagTransactions: tagTransactions.slice(0, Math.max(0, limit - categoryTransactions.length)),
      };
    },
    async restorePointers(householdId, moved, categoryId) {
      if (moved.categoryTransactions.length > 0)
        await q.query(
          `UPDATE transaction_categories SET rule_id = $2
            WHERE household_id = $1 AND transaction_id = ANY($3::uuid[]) AND rule_id IS NOT DISTINCT FROM $4
              AND source = 'rule' AND category_id = $5`,
          [householdId, moved.ruleId, moved.categoryTransactions, moved.toId, categoryId],
        );
      if (moved.tagTransactions.length > 0)
        await q.query(
          `UPDATE transaction_categories SET tag_rule_id = $2
            WHERE household_id = $1 AND transaction_id = ANY($3::uuid[]) AND tag_rule_id IS NOT DISTINCT FROM $4`,
          [householdId, moved.ruleId, moved.tagTransactions, moved.toId],
        );
    },
    async restoreRule(householdId, rule, key) {
      await q.query(
        `INSERT INTO rules (household_id, id, position, conditions, account_ids, category_id, enabled, condition_key,
                            tags, origin, version, created_at)
         VALUES ($1, $2, $3, $4::jsonb, $5::uuid[], $6, $7, $8, $9::text[], $10, $11,
                 COALESCE($12::timestamp AT TIME ZONE 'UTC', now()))`,
        [
          householdId,
          rule.id,
          rule.position,
          JSON.stringify(toJson(rule.conditions)),
          rule.accountIds,
          rule.categoryId,
          rule.enabled,
          key,
          rule.tags,
          rule.origin ?? null,
          rule.version,
          rule.createdAt ?? null,
        ],
      );
    },
    async saveMerge(householdId, record) {
      const snapshot: Snapshot = {
        kind: record.kind,
        before: record.before.map(toSnapshot),
        orderBefore: [...record.orderBefore],
        orderAfter: [...record.orderAfter],
        keptRuleId: record.keptRuleId,
        keptVersionAfter: record.keptVersionAfter,
        ...(record.keptContentAfter === undefined ? {} : { keptContentAfter: record.keptContentAfter }),
        repointed: (record.repointed ?? []).map((r) => ({ ...r })),
      };
      await q.query(
        `INSERT INTO rule_merges (household_id, id, actor_account_id, snapshot) VALUES ($1, $2, $3, $4::jsonb)`,
        [householdId, record.id, record.actorAccountId, JSON.stringify(snapshot)],
      );
      await q.query(
        `DELETE FROM rule_merges WHERE household_id = $1 AND id NOT IN
           (SELECT id FROM rule_merges WHERE household_id = $1 ORDER BY created_at DESC, id LIMIT ${MERGES_KEPT})`,
        [householdId],
      );
    },
    async getMerge(householdId, id) {
      const { rows } = await q.query<{ actor_account_id: string; snapshot: Snapshot }>(
        `SELECT actor_account_id, snapshot FROM rule_merges WHERE household_id = $1 AND id = $2`,
        [householdId, id],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        id,
        actorAccountId: row.actor_account_id,
        kind: row.snapshot.kind,
        before: row.snapshot.before.map(fromSnapshot),
        orderBefore: row.snapshot.orderBefore,
        orderAfter: row.snapshot.orderAfter,
        keptRuleId: row.snapshot.keptRuleId,
        keptVersionAfter: row.snapshot.keptVersionAfter,
        ...(row.snapshot.keptContentAfter === undefined
          ? {}
          : { keptContentAfter: row.snapshot.keptContentAfter }),
        repointed: row.snapshot.repointed ?? [],
      };
    },
    async deleteMerge(householdId, id) {
      await q.query(`DELETE FROM rule_merges WHERE household_id = $1 AND id = $2`, [householdId, id]);
    },
  };
}

/** The rules and the merge part in one transaction of the module. */
export const mergeTx = (q: HouseholdQueryRunner): MergeTx => ({ ...rulesTx(q), ...mergePort(q) });
