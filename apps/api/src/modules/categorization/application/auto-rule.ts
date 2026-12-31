import { firstRule, RULE_TEXT_MAX, type RuleSubject } from "../domain/index.ts";
import { merchantCondition } from "./review-rule.ts";
import {
  attentionOf,
  createRule,
  flagsOnly,
  memoized,
  namesOf,
  subjectOf,
  updateRule,
  type AuditHandOff,
  type RuleDeps,
  type RulesTx,
  type StoredRule,
} from "./rules.ts";

/**
 * BUD-14@PoC FR 20 (owner, 2026-12-31: «не пропонувати правила, а просто створювати його»): the rule of a merchant is
 * made by itself after the user's change of a transaction's category.
 */

const fold = (text: string) => text.trim().toLowerCase();

/**
 * A simple rule of exactly this merchant: its only condition is «Мерчант» equals — or contains, as the earlier switch
 * made them — this name, for every account. A rule with more in it is the user's own and is never rewritten.
 */
export function isMerchantRule(
  rule: Pick<StoredRule, "conditions" | "accountIds">,
  merchant: string,
): boolean {
  const [condition] = rule.conditions;
  return (
    rule.accountIds.length === 0 &&
    rule.conditions.length === 1 &&
    condition?.field === "merchant" &&
    (condition.operator === "equals" || condition.operator === "contains") &&
    fold(condition.value) === fold(merchant)
  );
}

/** The transaction as the rules see it, with the merchant the rule is about. */
export interface MerchantSubject {
  readonly merchant: string;
  readonly subject: RuleSubject;
}

/**
 * Read before the categorization transaction (ARC-04). Null — no rule can be about this transaction: it is gone or
 * takes no category by rules, or it has no merchant (or a name too long for a condition).
 */
export async function merchantSubject(
  deps: Pick<RuleDeps, "merchants" | "inputs">,
  householdId: string,
  transactionId: string,
): Promise<MerchantSubject | null> {
  const row = (await deps.inputs.inputs(householdId, [transactionId])).get(transactionId);
  if (!row || !row.eligible) return null;
  const subject = subjectOf(row, await namesOf(deps, householdId, [row]));
  const merchant = subject.merchant?.trim() ?? "";
  if (merchant === "" || merchant.length > RULE_TEXT_MAX || /[\r\n]/.test(merchant)) return null;
  return { merchant, subject };
}

export type MerchantRuleOutcome =
  | {
      readonly result: "created" | "updated";
      readonly ruleId: string;
      /** The rule's version now: «Відмінити» takes the change back only while nobody has edited it since. */
      readonly version: number;
      readonly merchant: string;
      readonly categoryId: string;
      /** «updated»: what the rule had before. */
      readonly previous: { readonly categoryId: string; readonly enabled: boolean } | null;
      readonly audit: AuditHandOff;
    }
  | { readonly result: "none"; readonly ruleId: string | null }
  | { readonly result: "limit" };

const NO_RULE: MerchantRuleOutcome = { result: "none", ruleId: null };

/**
 * Makes or changes the merchant's rule, under the space's rules lock in the caller's transaction (two requests at once
 * make one rule).
 *
 * `auto` — after a change of the category: nothing when the user's own, other rule decides this transaction (the change
 * is an exception to it), when the merchant's rule is switched off, or has this category already.
 * `always` — the user asked for every transaction of the merchant: the merchant's rule takes the category and is on.
 */
export async function makeMerchantRule(
  tx: RulesTx,
  deps: Pick<RuleDeps, "categories" | "accounts">,
  input: MerchantSubject & {
    readonly householdId: string;
    readonly actorAccountId: string;
    /** The new rule's id, if one is made. */
    readonly id: string;
    readonly categoryId: string;
    readonly mode: "auto" | "always";
  },
): Promise<MerchantRuleOutcome> {
  const { householdId, actorAccountId, merchant, categoryId, mode } = input;
  await tx.lockRules(householdId);
  const rules = await tx.rules(householdId);
  const lookups = memoized(deps);
  // BUD-21 FR 16: a rule «Переказ» only flags — it is never the merchant's category rule and never rewritten.
  const simple: StoredRule[] = [];
  for (const r of rules)
    if (isMerchantRule(r, merchant) && !(await flagsOnly(lookups, householdId, r))) simple.push(r);
  const current = simple.find((r) => r.enabled) ?? simple[0];
  if (mode === "auto") {
    const winner = await firstRule(
      rules,
      input.subject,
      (r) => attentionOf(lookups, householdId, r),
      (r) => flagsOnly(lookups, householdId, r),
    );
    if (winner && !simple.some((r) => r.id === winner.id)) return NO_RULE;
    if (current && !current.enabled) return { result: "none", ruleId: current.id };
  }
  if (current) {
    const changed = await updateRule(tx, {
      householdId,
      actorAccountId,
      id: current.id,
      fields: { categoryId, enabled: true },
    });
    if (changed.kind !== "ok" || changed.audit === null) return { result: "none", ruleId: current.id };
    return {
      result: "updated",
      ruleId: current.id,
      version: changed.rule.version,
      merchant,
      categoryId,
      previous: { categoryId: current.categoryId, enabled: current.enabled },
      audit: changed.audit,
    };
  }
  const made = await createRule(tx, {
    householdId,
    actorAccountId,
    id: input.id,
    fields: { conditions: merchantCondition(merchant), accountIds: [], categoryId, enabled: true, tags: [] },
  });
  if (made.kind === "limit") return { result: "limit" };
  if (made.kind !== "ok" || made.audit === null) return NO_RULE;
  return {
    result: "created",
    ruleId: made.rule.id,
    version: made.rule.version,
    merchant,
    categoryId,
    previous: null,
    audit: made.audit,
  };
}
