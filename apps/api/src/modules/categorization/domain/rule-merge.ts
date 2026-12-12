import { conditionKey, ONE_OF, RULE_ONE_OF_MAX, type RankedRule, type RuleCondition } from "./rule.ts";

/**
 * Merging category rules (BUD-14@main-flows FR 2–FR 6; owner decisions of 2026-12-12). Pure rules, no I/O.
 *
 * FR 2 (owner, Q2): only rules whose logic does not change after the merge can be merged — enabled rules with the same
 * category, the same tags, the same «Лише для рахунків» and the same conditions except one «дорівнює» («одне з») of a
 * text field whose values differ. The merged rule takes the place of the highest of them. Moving a lower rule's value
 * up must not change any transaction's result: a rule between the two places that sets another category or other tags
 * and could match the same transaction keeps that lower rule out of the group.
 */

type TextCondition = Extract<RuleCondition, { field: "merchant" | "description" }>;
type TextField = TextCondition["field"];

export interface MergeRule extends RankedRule {
  readonly position: number;
  readonly tags: readonly string[];
}

export type MergeGroup =
  /** FR 2: one rule «одне з» takes the place of the highest; `values` — the whole list of the field. */
  | {
      readonly kind: "mergeable";
      readonly ruleIds: readonly string[];
      readonly keepRuleId: string;
      readonly field: TextField;
      /** The index of the merged condition in the kept rule's conditions. */
      readonly conditionIndex: number;
      readonly values: readonly string[];
    }
  /** FR 4: the same condition, the same category, the same tags — «Об'єднати» keeps the highest. */
  | { readonly kind: "duplicate"; readonly ruleIds: readonly string[]; readonly keepRuleId: string }
  /** FR 4: the same condition, different categories — the person chooses which rule stays. */
  | { readonly kind: "conflict"; readonly ruleIds: readonly string[]; readonly keepRuleId: null };

const fold = (text: string) => text.trim().toLowerCase();
const tagsKey = (tags: readonly string[]) => JSON.stringify([...new Set(tags.map(fold))].sort());

const isValueSet = (c: RuleCondition): c is TextCondition =>
  (c.field === "merchant" || c.field === "description") && (c.operator === "equals" || c.operator === ONE_OF);

const valuesOf = (c: TextCondition): readonly string[] =>
  c.operator === ONE_OF ? c.values : [(c as { value: string }).value];

const distinct = (values: readonly string[]): string[] => {
  const seen = new Map<string, string>();
  for (const v of values) if (!seen.has(fold(v))) seen.set(fold(v), v.trim());
  return [...seen.values()];
};

/** Whether the text of a condition can hold for a value (any case). */
function textHolds(c: TextCondition, value: string): boolean {
  const v = fold(value);
  switch (c.operator) {
    case "equals":
      return fold(c.value) === v;
    case "contains":
      return v.includes(fold(c.value));
    case ONE_OF:
      return c.values.some((x) => fold(x) === v);
  }
}

/** True only when no transaction can match both rules (proved from their texts or accounts); false — unknown. */
function disjoint(a: MergeRule, b: MergeRule): boolean {
  if (
    a.accountIds.length > 0 &&
    b.accountIds.length > 0 &&
    !a.accountIds.some((x) => b.accountIds.includes(x))
  )
    return true;
  const accountA = a.conditions.flatMap((c) => (c.field === "account" ? [c.value] : []));
  const accountB = b.conditions.flatMap((c) => (c.field === "account" ? [c.value] : []));
  if (accountA.some((x) => accountB.some((y) => x !== y))) return true;
  for (const ca of a.conditions)
    for (const cb of b.conditions) {
      if ((ca.field !== "merchant" && ca.field !== "description") || cb.field !== ca.field) continue;
      if (isValueSet(ca) && !valuesOf(ca).some((v) => textHolds(cb as TextCondition, v))) return true;
      if (isValueSet(cb as RuleCondition) && !valuesOf(cb as TextCondition).some((v) => textHolds(ca, v)))
        return true;
    }
  return false;
}

/** Everything of a rule except the condition at `skip`: the key two mergeable rules share. */
function restKey(rule: MergeRule, skip: number): string {
  return JSON.stringify([
    conditionKey({ conditions: rule.conditions.filter((_, i) => i !== skip), accountIds: rule.accountIds }),
    rule.categoryId,
    tagsKey(rule.tags),
  ]);
}

/**
 * Whether `member` can move up to the place of `anchor` without changing a result: no enabled rule strictly between
 * them (outside `same`, which is merged too) sets another category or other tags and could match what `member` matches.
 */
function raisable(
  member: MergeRule,
  anchor: MergeRule,
  rules: readonly MergeRule[],
  skipped: ReadonlySet<string>,
  same: ReadonlySet<string>,
): boolean {
  return !rules.some(
    (r) =>
      r.position > anchor.position &&
      r.position < member.position &&
      r.enabled &&
      !skipped.has(r.id) &&
      !same.has(r.id) &&
      (r.categoryId !== member.categoryId || tagsKey(r.tags) !== tagsKey(member.tags)) &&
      !disjoint(r, member),
  );
}

/** The conditions of the rule at `index` with its value list replaced by `values` («одне з», or «дорівнює» for one). */
export function withValues(
  conditions: readonly RuleCondition[],
  index: number,
  values: readonly string[],
): RuleCondition[] {
  return conditions.map((c, i) => {
    if (i !== index || !isValueSet(c)) return c;
    return { field: c.field, operator: ONE_OF, values: [...values] };
  });
}

interface Candidate {
  readonly rule: MergeRule;
  readonly index: number;
  readonly field: TextField;
}

/**
 * FR 2, FR 4: the groups to offer, the highest anchor first. Rules of different kinds («Переказ» and a category rule) with
 * the same conditions are no conflict: merging them would delete a rule that works. `skipped` — rules that need attention (their category or
 * an account is gone): they apply to nothing and are never offered. Disabled rules are never offered either.
 */
export function findMergeGroups(
  allRules: readonly MergeRule[],
  skipped: ReadonlySet<string> = new Set(),
  /** Rules «Переказ»: they only flag a transaction, so they never clash with a category rule (lead decision #1621). */
  flagging: ReadonlySet<string> = new Set(),
): MergeGroup[] {
  const rules = [...allRules].sort((a, b) => a.position - b.position);
  const live = rules.filter((r) => r.enabled && !skipped.has(r.id));
  const groups: MergeGroup[] = [];
  const used = new Set<string>();

  // FR 4: the same condition — a duplicate (one category, one set of tags) or a conflict (several categories).
  const byKey = new Map<string, MergeRule[]>();
  for (const r of live) {
    const k = `${flagging.has(r.id) ? "flag" : "category"}|${conditionKey(r)}`;
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  for (const same of byKey.values()) {
    if (same.length < 2) continue;
    if (new Set(same.map((r) => r.categoryId)).size > 1) {
      groups.push({ kind: "conflict", ruleIds: same.map((r) => r.id), keepRuleId: null });
    } else if (new Set(same.map((r) => tagsKey(r.tags))).size === 1) {
      groups.push({ kind: "duplicate", ruleIds: same.map((r) => r.id), keepRuleId: same[0]!.id });
    } else continue;
    for (const r of same) used.add(r.id);
  }

  // FR 2: rules that differ in the values of one text field.
  const buckets = new Map<string, Candidate[]>();
  for (const rule of live) {
    if (used.has(rule.id)) continue;
    for (const [index, c] of rule.conditions.entries()) {
      if (!isValueSet(c)) continue;
      const k = `${c.field}|${restKey(rule, index)}`;
      buckets.set(k, [...(buckets.get(k) ?? []), { rule, index, field: c.field }]);
    }
  }
  const ordered = [...buckets.values()]
    .filter((b) => new Set(b.map((m) => m.rule.id)).size >= 2)
    .sort((a, b) => b.length - a.length || a[0]!.rule.position - b[0]!.rule.position);
  for (const bucket of ordered) {
    const free = bucket.filter((m) => !used.has(m.rule.id));
    if (free.length < 2) continue;
    const anchor = free[0]!;
    const sameBucket = new Set(free.map((m) => m.rule.id));
    const members: Candidate[] = [anchor];
    let values = distinct(valuesOf(anchor.rule.conditions[anchor.index] as TextCondition));
    const total = (rule: MergeRule, index: number) =>
      rule.conditions.reduce(
        (n, c, i) => n + (i !== index && c.field !== "amount" && c.operator === ONE_OF ? c.values.length : 0),
        0,
      );
    for (const m of free.slice(1)) {
      const next = distinct([...values, ...valuesOf(m.rule.conditions[m.index] as TextCondition)]);
      if (next.length + total(anchor.rule, anchor.index) > RULE_ONE_OF_MAX) continue;
      if (!raisable(m.rule, anchor.rule, rules, skipped, sameBucket)) continue;
      members.push(m);
      values = next;
    }
    if (members.length < 2) continue;
    groups.push({
      kind: "mergeable",
      ruleIds: members.map((m) => m.rule.id),
      keepRuleId: anchor.rule.id,
      field: anchor.field,
      conditionIndex: anchor.index,
      values,
    });
    for (const m of members) used.add(m.rule.id);
  }

  const position = new Map(rules.map((r) => [r.id, r.position]));
  return groups.sort((a, b) => position.get(a.ruleIds[0]!)! - position.get(b.ruleIds[0]!)!);
}

/** The merged rule's conditions of a «mergeable» group: the kept rule's, with the field's values merged. */
export function mergedConditions(
  anchor: MergeRule,
  group: Extract<MergeGroup, { kind: "mergeable" }>,
): RuleCondition[] {
  return withValues(anchor.conditions, group.conditionIndex, group.values);
}

/**
 * FR 3: a new rule that can be added to an existing one — the same category, tags, accounts and conditions except one
 * «дорівнює» (or «одне з») of a text field with other values. Identical conditions give no offer (the warning about a
 * duplicate stays, owner Q3 option а). The offer is for the highest such rule that can take the values without a change
 * of results (the new rule would stand last; the rules below the existing one are checked as in `findMergeGroups`).
 */
export function mergeOffer(
  fresh: Omit<MergeRule, "id" | "position">,
  allRules: readonly MergeRule[],
  skipped: ReadonlySet<string> = new Set(),
): {
  readonly ruleId: string;
  readonly field: TextField;
  readonly addedValues: readonly string[];
  readonly values: readonly string[];
  readonly conditions: readonly RuleCondition[];
} | null {
  if (!fresh.enabled) return null;
  const rules = [...allRules].sort((a, b) => a.position - b.position);
  const last = (rules.at(-1)?.position ?? 0) + 1;
  const member: MergeRule = { ...fresh, id: "new", position: last };
  for (const [index, c] of fresh.conditions.entries()) {
    if (!isValueSet(c)) continue;
    const key = restKey(member, index);
    for (const e of rules) {
      if (!e.enabled || skipped.has(e.id)) continue;
      for (const [i, ec] of e.conditions.entries()) {
        if (!isValueSet(ec) || ec.field !== c.field || restKey(e, i) !== key) continue;
        const have = new Set(valuesOf(ec).map(fold));
        const added = distinct(valuesOf(c)).filter((v) => !have.has(fold(v)));
        if (added.length === 0) continue;
        const values = distinct([...valuesOf(ec), ...added]);
        const rest = e.conditions.reduce(
          (n, x, j) => n + (j !== i && x.field !== "amount" && x.operator === ONE_OF ? x.values.length : 0),
          0,
        );
        if (values.length + rest > RULE_ONE_OF_MAX) continue;
        if (!raisable(member, e, rules, skipped, new Set())) continue;
        return {
          ruleId: e.id,
          field: c.field,
          addedValues: added,
          values,
          conditions: withValues(e.conditions, i, values),
        };
      }
    }
  }
  return null;
}

/**
 * FR 5: what a closed group looks like — its members and what each decides by. The group is offered again once
 * this changes (a rule's conditions, accounts, category, tags or «Увімкнено»; a moved rule is no change).
 */
export function groupSignature(rules: readonly MergeRule[], ruleIds: readonly string[]): string {
  const byId = new Map(rules.map((r) => [r.id, r]));
  return JSON.stringify(
    [...ruleIds].sort().map((id) => {
      const r = byId.get(id);
      return r === undefined ? [id] : [id, conditionKey(r), r.categoryId, r.enabled, tagsKey(r.tags)];
    }),
  );
}

/** The key of a group: its rules, order aside. */
export const groupKey = (ruleIds: readonly string[]): string => [...ruleIds].sort().join(",");
