import { Money } from "@willowsum/domain-kernel";
import type { z } from "zod";
import { DatabaseBusyError } from "../../../../platform/db/connection-budget.ts";
import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { enqueueJob } from "../../../../platform/queue/index.ts";
import type { AuditHandOff, RulesTx, StoredRule } from "../../application/index.ts";
import type { RuleCondition } from "../../domain/index.ts";
import { AUDIT_JOB } from "../queue/job.ts";

/**
 * The category rules through the module's own role (migrations/0003_rules.sql). The row policy binds the space; SQL
 * filters it too. A condition is stored as JSON: an amount as its decimal string and currency.
 */
export type StoredCondition =
  | { field: "merchant" | "description"; operator: "equals" | "contains"; value: string }
  | { field: "merchant" | "description"; operator: "oneOf"; values: readonly string[] }
  | { field: "amount"; operator: "equals" | "greater" | "less"; value: { amount: string; currency: string } }
  | { field: "account"; operator: "equals"; value: string };

export interface Row {
  id: string;
  position: number;
  conditions: StoredCondition[];
  account_ids: string[];
  category_id: string;
  enabled: boolean;
  tags: string[];
  version: number;
  created_at: string;
  origin: "history" | null;
}

export const toJson = (conditions: readonly RuleCondition[]): StoredCondition[] =>
  conditions.map((c) =>
    c.field === "amount"
      ? {
          field: c.field,
          operator: c.operator,
          value: { amount: c.value.toDecimalString(), currency: c.value.currency },
        }
      : { ...c },
  );

export const fromJson = (conditions: readonly StoredCondition[]): RuleCondition[] =>
  conditions.map((c) =>
    c.field === "amount" ? { ...c, value: Money.of(c.value.amount, c.value.currency) } : c,
  );

export const stored = (r: Row): StoredRule => ({
  id: r.id,
  position: r.position,
  conditions: fromJson(r.conditions),
  accountIds: r.account_ids,
  categoryId: r.category_id,
  enabled: r.enabled,
  tags: r.tags,
  version: r.version,
  createdAt: r.created_at,
  origin: r.origin,
});

const LOAD_RULES = `SELECT id, position, conditions, account_ids, category_id, enabled, tags, version, origin,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS created_at FROM rules
          WHERE household_id = $1 ORDER BY position`;

/**
 * A digest of everything the rules' matching reads, computed by the database from the rows (nothing but the digest
 * travels): any change of a rule, its order, a new or a deleted one changes it.
 */
const RULES_DIGEST = `SELECT encode(sha256(convert_to(coalesce(string_agg(
         concat_ws('|', id, position, version, enabled, category_id, account_ids, tags, origin, created_at, conditions),
         E'\\n' ORDER BY position), ''), 'UTF8')), 'hex') AS digest
        FROM rules WHERE household_id = $1`;

/** The rules most recently loaded for a new transaction, per space, with the digest they were loaded under. */
const loadedForNew = new Map<string, { readonly digest: string; readonly rules: readonly StoredRule[] }>();
const LOADED_SPACES_MAX = 500;

/**
 * BUD-14 FR 1, #1619: the rules of a space for the job of a new transaction. The digest is read in the caller's
 * transaction (its own space and snapshot); an equal digest means equal rows, so the cached list is the list a load
 * would give — whoever loaded it, and even if the loading transaction rolled back, because the digest covers every
 * field the list is made of.
 */
async function rulesForNew(q: HouseholdQueryRunner, householdId: string): Promise<readonly StoredRule[]> {
  const { rows: digests } = await q.query<{ digest: string }>(RULES_DIGEST, [householdId]);
  const digest = digests[0]?.digest ?? "";
  const known = loadedForNew.get(householdId);
  if (known !== undefined && known.digest === digest) return known.rules;
  const { rows } = await q.query<Row>(LOAD_RULES, [householdId]);
  const rules = rows.map(stored);
  loadedForNew.delete(householdId);
  if (loadedForNew.size >= LOADED_SPACES_MAX) loadedForNew.delete(loadedForNew.keys().next().value!);
  loadedForNew.set(householdId, { digest, rules });
  return rules;
}

/**
 * Keeps the space's rules as they are until the caller's transaction ends: a change of them (`lockRules`) waits, other
 * holders of this shared lock do not.
 */
export async function shareRules(q: HouseholdQueryRunner): Promise<void> {
  await q.query(`SELECT pg_advisory_xact_lock_shared(hashtextextended('categorization.rules:' || $1, 0))`, [
    q.householdId,
  ]);
}

/** How long a change that holds a transaction's row waits for the space's rules lock (`lockRulesWithin`). */
const RULES_LOCK_WAIT = "5s";

/**
 * `lockRules` for a caller that already holds a row of module transactions: a run holds the rules lock and waits for
 * that row to add its tags, a wait no database sees. After `RULES_LOCK_WAIT` the caller gives up: its transaction rolls
 * back, nothing is written, the request answers 503 (try again) and the run goes on.
 */
export async function lockRulesWithin(q: HouseholdQueryRunner): Promise<void> {
  const { rows } = await q.query<{ before: string }>(`SELECT current_setting('lock_timeout') AS before`);
  await q.query(`SELECT set_config('lock_timeout', $1, true)`, [RULES_LOCK_WAIT]);
  try {
    await rulesTx(q).lockRules(q.householdId);
  } catch (error) {
    if ((error as { code?: unknown }).code === "55P03") throw new DatabaseBusyError();
    throw error;
  }
  await q.query(`SELECT set_config('lock_timeout', $1, true)`, [rows[0]!.before]);
}

export function rulesTx(q: HouseholdQueryRunner): RulesTx {
  return {
    async lockRules(householdId) {
      await q.query(`SELECT pg_advisory_xact_lock(hashtextextended('categorization.rules:' || $1, 0))`, [
        householdId,
      ]);
    },
    async rules(householdId) {
      const { rows } = await q.query<Row>(LOAD_RULES, [householdId]);
      return rows.map(stored);
    },
    rulesForNew: (householdId) => rulesForNew(q, householdId),
    async insertRule(householdId, rule, key) {
      await q.query(
        `INSERT INTO rules (household_id, id, position, conditions, account_ids, category_id, enabled, condition_key,
                            tags, origin)
         VALUES ($1, $2, $3, $4::jsonb, $5::uuid[], $6, $7, $8, $9::text[], $10)`,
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
        ],
      );
    },
    async updateRule(householdId, rule, key) {
      await q.query(
        `UPDATE rules SET conditions = $3::jsonb, account_ids = $4::uuid[], category_id = $5, enabled = $6,
                          condition_key = $7, version = $8, tags = $9::text[], updated_at = now()
          WHERE household_id = $1 AND id = $2`,
        [
          householdId,
          rule.id,
          JSON.stringify(toJson(rule.conditions)),
          rule.accountIds,
          rule.categoryId,
          rule.enabled,
          key,
          rule.version,
          rule.tags,
        ],
      );
    },
    async setOrder(householdId, ids) {
      // The unique position is checked at commit (DEFERRABLE), so the rules may pass through each other's places.
      await q.query(
        `UPDATE rules r SET position = o.position, version = r.version + 1, updated_at = now()
           FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, position)
          WHERE r.household_id = $1 AND r.id = o.id AND r.position <> o.position`,
        [householdId, ids],
      );
    },
    async deleteRule(householdId, id) {
      // FR 15: the transactions it categorized or tagged keep their category and tags; only the reference goes (their
      // version stays: nothing a bulk action or a run would restore changed).
      await q.query(
        `UPDATE transaction_categories SET rule_id = NULL WHERE household_id = $1 AND rule_id = $2`,
        [householdId, id],
      );
      await q.query(
        `UPDATE transaction_categories SET tag_rule_id = NULL WHERE household_id = $1 AND tag_rule_id = $2`,
        [householdId, id],
      );
      await q.query(`DELETE FROM rules WHERE household_id = $1 AND id = $2`, [householdId, id]);
    },
    async sameConditions(householdId, key, exceptId) {
      const { rows } = await q.query<{ id: string }>(
        `SELECT id FROM rules WHERE household_id = $1 AND condition_key = $2 AND id <> $3
          ORDER BY position LIMIT 1`,
        [householdId, key, exceptId],
      );
      return rows[0]?.id ?? null;
    },
    async appliedCounts(householdId) {
      const { rows } = await q.query<{ rule_id: string; count: string }>(
        `SELECT rule_id, count(*) AS count FROM transaction_categories
          WHERE household_id = $1 AND source = 'rule' AND rule_id IS NOT NULL GROUP BY rule_id`,
        [householdId],
      );
      return new Map(rows.map((r) => [r.rule_id, Number(r.count)]));
    },
    async moveRules(householdId, sourceId, targetId) {
      const { rowCount } = await q.query(
        `UPDATE rules SET category_id = $3, version = version + 1, updated_at = now()
          WHERE household_id = $1 AND category_id = $2`,
        [householdId, sourceId, targetId],
      );
      return rowCount ?? 0;
    },
    async enqueueAudit(_householdId, handOff: AuditHandOff) {
      await enqueueJob(q, AUDIT_JOB, handOff.key, handOff as z.infer<typeof AUDIT_JOB.schema>);
    },
  };
}

/** BUD-01@PoC AC 23: how many category rules of the space set the category (the dialog names them; they do not hold it). */
export async function ruleCount(
  q: HouseholdQueryRunner,
  householdId: string,
  categoryId: string,
): Promise<number> {
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM rules WHERE household_id = $1 AND category_id = $2`,
    [householdId, categoryId],
  );
  return rows[0]?.n ?? 0;
}
