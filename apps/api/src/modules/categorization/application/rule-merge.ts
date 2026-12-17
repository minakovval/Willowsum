import { createHash } from "node:crypto";
import {
  conditionKey,
  findMergeGroups,
  groupKey,
  groupSignature,
  mergedConditions,
  mergeOffer,
  ruleMatches,
  type MergeGroup,
  type RuleMatcher,
} from "../domain/index.ts";
import {
  deleteAudit,
  flagsOnly,
  listRules,
  memoized,
  namesOf,
  ruleAudit,
  subjectOf,
  type AuditHandOff,
  type RuleDeps,
  type RuleFields,
  type RulesTx,
  type StoredRule,
} from "./rules.ts";

/**
 * Merging category rules (BUD-14@main-flows FR 2–FR 6; row G8 part 2, server side): the groups «Можна об'єднати: N
 * груп правил», «Об'єднати», «×» (a closed group is not offered again until one of its rules changes), «Відмінити», and
 * the check on the creation of a rule («Додати до правила»). The rules are in the space's priority order; one change
 * is one transaction under the space's rules lock (as every change of the rules).
 */

/** What one «Об'єднати» did, to take it back: the rules as they were, and the state right after it. */
export interface MergeRecord {
  readonly id: string;
  readonly actorAccountId: string;
  readonly kind: MergeGroup["kind"];
  /** The rules of the group before the merge (full, with their places and creation times). */
  readonly before: readonly StoredRule[];
  /** Every rule id of the space in order, before and right after the merge. */
  readonly orderBefore: readonly string[];
  readonly orderAfter: readonly string[];
  readonly keptRuleId: string;
  /** The kept rule's version right after the merge: «Відмінити» works while it is the same. */
  readonly keptVersionAfter: number;
  /**
   * #1633: what the kept rule decides by right after the merge (not its place: a rule moved elsewhere shifts it and
   * bumps its version). Absent in a merge made before: its version is compared.
   */
  readonly keptContentAfter?: string;
  /**
   * #1633: the transactions each removed rule named («за правилом №») before the merge, to name it again on «Відмінити»
   * — at most `REPOINTED_MAX` per merge, which of them is not defined (the update has no order); a transaction beyond the cap keeps naming the kept rule.
   */
  readonly repointed?: readonly RepointedRule[];
}

/** What a rule decides by, without its place and version. */
const contentOf = (r: StoredRule): string =>
  JSON.stringify([conditionKey(r), r.categoryId, r.enabled, r.tags, r.accountIds]);

/** The transactions that named a removed rule for their category and for their tags, and the rule they name now. */
export interface RepointedRule {
  readonly ruleId: string;
  /** The rule they were given at the merge; null — none (a conflict). */
  readonly toId: string | null;
  readonly categoryTransactions: readonly string[];
  readonly tagTransactions: readonly string[];
}

/** How many transactions of one merge are remembered for «Відмінити» (the snapshot is a JSON column, not a table). */
export const REPOINTED_MAX = 5000;

/** The merge part of the categorization schema (migrations/0014_rule_merge.sql), in the same transaction as the rules. */
export interface MergePort {
  dismissals(householdId: string): Promise<ReadonlyMap<string, string>>;
  saveDismissal(
    householdId: string,
    key: string,
    ruleIds: readonly string[],
    signature: string,
  ): Promise<void>;
  /** Forgets the closed groups that name a rule no longer there. */
  pruneDismissals(householdId: string, liveRuleIds: readonly string[]): Promise<void>;
  /**
   * The transactions a merged rule categorized or tagged: now «за правилом №» of `toId`; null — no rule. Returns the
   * transactions it changed (at most `limit` of each kind are named; all are changed).
   */
  repoint(
    householdId: string,
    fromId: string,
    toId: string | null,
    limit: number,
  ): Promise<{
    readonly categoryTransactions: readonly string[];
    readonly tagTransactions: readonly string[];
  }>;
  /**
   * «Відмінити»: those transactions name `ruleId` again — only those still as the merge left them (naming `toId` and,
   * for the category, still given `categoryId` by a rule); one that was changed since keeps what it has now.
   */
  restorePointers(householdId: string, repointed: RepointedRule, categoryId: string): Promise<void>;
  /** A rule back with its own place, version and creation time (a «Відмінити»). */
  restoreRule(householdId: string, rule: StoredRule, key: string): Promise<void>;
  saveMerge(householdId: string, record: MergeRecord): Promise<void>;
  getMerge(householdId: string, id: string): Promise<MergeRecord | null>;
  deleteMerge(householdId: string, id: string): Promise<void>;
}

export type MergeTx = RulesTx & MergePort;

/** Whole groups the server found, with what the screen shows. */
export interface ListedGroup {
  readonly group: MergeGroup;
  /** The rules in priority order. */
  readonly rules: readonly StoredRule[];
  /** The conditions of the rule that stays (FR 4: «в яке правило»). */
  readonly resulting: RuleMatcher;
}

const keepers = (rules: readonly StoredRule[], group: MergeGroup): StoredRule =>
  rules.find((r) => r.id === (group.keepRuleId ?? group.ruleIds[0]))!;

function resultOf(rules: readonly StoredRule[], group: MergeGroup): RuleMatcher {
  const anchor = keepers(rules, group);
  return group.kind === "mergeable"
    ? { conditions: mergedConditions(anchor, group), accountIds: anchor.accountIds }
    : anchor;
}

/**
 * FR 4, FR 5: the groups to offer now — not those closed with «×» while their rules are as they were. A rule that needs
 * attention (its category or an account is gone) and a disabled one are never in a group.
 */
export async function listMergeGroups(
  tx: MergeTx,
  deps: Pick<RuleDeps, "categories" | "accounts">,
  householdId: string,
  includeClosed = false,
): Promise<{ groups: ListedGroup[]; all: readonly MergeGroup[]; rules: readonly StoredRule[] }> {
  // One lookup per category for both reads below (#1633): the attention of a rule and whether it only flags.
  const lookups = memoized(deps);
  const listed = await listRules(tx, lookups, householdId);
  const rules = listed.map((l) => l.rule);
  const skipped = new Set(listed.filter((l) => l.attention !== null).map((l) => l.rule.id));
  const flagging = new Set<string>();
  for (const r of rules) if (await flagsOnly(lookups, householdId, r)) flagging.add(r.id);
  const all = findMergeGroups(rules, skipped, flagging);
  const closed = await tx.dismissals(householdId);
  const open = all.filter(
    (g) => includeClosed || closed.get(groupKey(g.ruleIds)) !== groupSignature(rules, g.ruleIds),
  );
  return {
    all,
    rules,
    groups: open.map((group) => ({
      group,
      rules: group.ruleIds.map((id) => rules.find((r) => r.id === id)!),
      resulting: resultOf(rules, group),
    })),
  };
}

/** How many transactions each matcher matches among the newest `scanMax` of the space; one read for all. */
export async function affectedCounts(
  deps: Pick<RuleDeps, "merchants" | "inputs">,
  householdId: string,
  matchers: readonly RuleMatcher[],
  scanMax: number,
): Promise<{ counts: number[]; truncated: boolean }> {
  if (matchers.length === 0) return { counts: [], truncated: false };
  // One read for all groups, bounded by `scanMax` as «Показати».
  const { items, more } = await deps.inputs.candidates(householdId, scanMax);
  const names = await namesOf(deps, householdId, items, true);
  const subjects = items.map((row) => subjectOf(row, names));
  return {
    counts: matchers.map((m) => subjects.reduce((n, s) => n + (ruleMatches(m, s) ? 1 : 0), 0)),
    truncated: more,
  };
}

export type CloseResult = { readonly kind: "ok" } | { readonly kind: "not-found" };

/** FR 5: «×» — the group is not offered until one of its rules changes. */
export async function dismissGroup(
  tx: MergeTx,
  deps: Pick<RuleDeps, "categories" | "accounts">,
  input: { readonly householdId: string; readonly ruleIds: readonly string[] },
): Promise<CloseResult> {
  await tx.lockRules(input.householdId);
  const { all, rules } = await listMergeGroups(tx, deps, input.householdId, true);
  const key = groupKey(input.ruleIds);
  const group = all.find((g) => groupKey(g.ruleIds) === key);
  if (!group) return { kind: "not-found" };
  await tx.saveDismissal(input.householdId, key, group.ruleIds, groupSignature(rules, group.ruleIds));
  await tx.pruneDismissals(
    input.householdId,
    rules.map((r) => r.id),
  );
  return { kind: "ok" };
}

export type MergeResult =
  | {
      readonly kind: "ok";
      readonly mergeId: string;
      readonly mergedCount: number;
      readonly rule: StoredRule;
      readonly audits: readonly AuditHandOff[];
    }
  /** A rule of the request is not in the space (never was, or is gone: another space's rule looks the same). */
  | { readonly kind: "not-found" }
  /** The group is not (or no longer) one the server offers: its rules changed since they were read. */
  | { readonly kind: "stale" }
  /** A conflict needs `keepRuleId`, one of its rules. */
  | { readonly kind: "choose" };

/**
 * FR 4, FR 6: «Об'єднати» — a group of «mergeable» becomes the highest rule with the merged list, the others go; a
 * duplicate keeps the highest; a conflict keeps the one the person chose and deletes the rest. No transaction changes
 * its category: the transactions of a removed rule with the same category now say «за правилом №» of the kept one.
 */
export async function mergeRules(
  tx: MergeTx,
  deps: Pick<RuleDeps, "categories" | "accounts">,
  input: {
    readonly householdId: string;
    readonly actorAccountId: string;
    readonly mergeId: string;
    readonly ruleIds: readonly string[];
    readonly keepRuleId: string | null;
  },
): Promise<MergeResult> {
  const { householdId } = input;
  await tx.lockRules(householdId);
  const { all, rules } = await listMergeGroups(tx, deps, householdId, true);
  if (input.ruleIds.some((id) => !rules.some((r) => r.id === id))) return { kind: "not-found" };
  const group = all.find((g) => groupKey(g.ruleIds) === groupKey(input.ruleIds));
  if (!group) return { kind: "stale" };
  const keepId =
    group.kind === "conflict"
      ? input.keepRuleId !== null && group.ruleIds.includes(input.keepRuleId)
        ? input.keepRuleId
        : null
      : group.keepRuleId;
  if (keepId === null) return { kind: "choose" };
  const kept = rules.find((r) => r.id === keepId)!;
  const removed = rules.filter((r) => group.ruleIds.includes(r.id) && r.id !== keepId);
  const audits: AuditHandOff[] = [];

  if (group.kind === "mergeable") {
    const next: StoredRule = {
      ...kept,
      conditions: mergedConditions(kept, group),
      version: kept.version + 1,
    };
    await tx.updateRule(householdId, next, conditionKey(next));
    audits.push(ruleAudit(input.actorAccountId, kept, next));
  }
  const repointed: RepointedRule[] = [];
  let room = REPOINTED_MAX;
  for (const rule of removed) {
    // The same category: «за правилом №…» now names the kept rule. Another category (a conflict): no rule is named.
    const toId = rule.categoryId === kept.categoryId ? keepId : null;
    const moved = await tx.repoint(householdId, rule.id, toId, room);
    room -= moved.categoryTransactions.length + moved.tagTransactions.length;
    repointed.push({ ruleId: rule.id, toId, ...moved });
    await tx.deleteRule(householdId, rule.id);
    audits.push(deleteAudit(input.actorAccountId, rule));
  }
  const orderAfter = rules.filter((r) => !removed.some((x) => x.id === r.id)).map((r) => r.id);
  await tx.setOrder(householdId, orderAfter);
  const after = await tx.rules(householdId);
  const keptAfter = after.find((r) => r.id === keepId)!;
  await tx.saveMerge(householdId, {
    id: input.mergeId,
    actorAccountId: input.actorAccountId,
    kind: group.kind,
    before: rules.filter((r) => group.ruleIds.includes(r.id)),
    orderBefore: rules.map((r) => r.id),
    orderAfter,
    keptRuleId: keepId,
    keptVersionAfter: keptAfter.version,
    keptContentAfter: contentOf(keptAfter),
    repointed,
  });
  for (const a of audits) await tx.enqueueAudit(householdId, a);
  return {
    kind: "ok",
    mergeId: input.mergeId,
    mergedCount: group.ruleIds.length,
    rule: keptAfter,
    audits,
  };
}

/** The rules the merge relied on: the group's and those between them in the order it found. */
function usedRules(record: MergeRecord): ReadonlySet<string> {
  const group = new Set(record.before.map((r) => r.id));
  const at = record.orderBefore.flatMap((id, i) => (group.has(id) ? [i] : []));
  const removed = new Set(record.before.filter((r) => r.id !== record.keptRuleId).map((r) => r.id));
  return new Set(
    record.orderBefore.slice(Math.min(...at), Math.max(...at) + 1).filter((id) => !removed.has(id)),
  );
}

/**
 * #1633: «Відмінити» stops only for a change of the rules the merge used — the kept rule's version is checked apart —
 * not for any other rule created, moved or deleted: the used rules that are still there keep the order they had.
 */
function usedOrderHolds(record: MergeRecord, current: readonly StoredRule[]): boolean {
  const used = usedRules(record);
  const was = record.orderAfter.filter((id) => used.has(id) && current.some((r) => r.id === id));
  const now = current.map((r) => r.id).filter((id) => used.has(id));
  return JSON.stringify(was) === JSON.stringify(now);
}

/**
 * The order after «Відмінити»: the current order of the space, each rule that went back right after the rule that
 * stood before it when the merge was made (the nearest one still there), so what was changed outside the merge stays.
 */
function orderRestored(record: MergeRecord, current: readonly StoredRule[]): string[] {
  const order = current.map((r) => r.id);
  const now = new Set(order);
  for (const [i, id] of record.orderBefore.entries()) {
    if (now.has(id)) continue;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const place = order.indexOf(record.orderBefore[j]!);
      if (place >= 0) {
        at = place + 1;
        break;
      }
    }
    order.splice(at, 0, id);
    now.add(id);
  }
  return order;
}

export type UndoResult =
  | { readonly kind: "ok"; readonly audits: readonly AuditHandOff[] }
  | { readonly kind: "not-found" }
  /** The merged rule, or the rules it relied on, changed since the merge: the exact previous state cannot be restored. */
  | { readonly kind: "changed" };

/**
 * FR 6, AC7: «Відмінити» — the separate rules come back as they were: order, conditions, «Увімкнено», «Лише для
 * рахунків», category, tags and creation time. Only while the rules are as the merge left them.
 */
export async function undoMerge(
  tx: MergeTx,
  input: { readonly householdId: string; readonly actorAccountId: string; readonly mergeId: string },
): Promise<UndoResult> {
  const { householdId } = input;
  await tx.lockRules(householdId);
  const record = await tx.getMerge(householdId, input.mergeId);
  if (!record) return { kind: "not-found" };
  const current = await tx.rules(householdId);
  const kept = current.find((r) => r.id === record.keptRuleId);
  if (
    !kept ||
    (record.keptContentAfter === undefined
      ? kept.version !== record.keptVersionAfter
      : contentOf(kept) !== record.keptContentAfter) ||
    !usedOrderHolds(record, current)
  )
    return { kind: "changed" };
  const audits: AuditHandOff[] = [];
  const was = record.before.find((r) => r.id === record.keptRuleId)!;
  if (record.kind === "mergeable") {
    const back: StoredRule = { ...was, version: kept.version + 1 };
    await tx.updateRule(householdId, back, conditionKey(back));
    audits.push(ruleAudit(input.actorAccountId, kept, back));
  }
  let slot = current.length;
  for (const rule of record.before) {
    if (rule.id === record.keptRuleId) continue;
    const restored: StoredRule = { ...rule, position: ++slot, version: rule.version + 1 };
    await tx.restoreRule(householdId, restored, conditionKey(restored));
    audits.push(ruleAudit(input.actorAccountId, null, restored));
  }
  await tx.setOrder(householdId, orderRestored(record, current));
  for (const moved of record.repointed ?? [])
    await tx.restorePointers(
      householdId,
      moved,
      record.before.find((r) => r.id === moved.ruleId)!.categoryId,
    );
  await tx.deleteMerge(householdId, record.id);
  for (const a of audits) await tx.enqueueAudit(householdId, a);
  return { kind: "ok", audits };
}

export type OfferResult = {
  readonly ruleId: string;
  readonly field: "merchant" | "description";
  readonly addedValues: readonly string[];
  readonly values: readonly string[];
} | null;

/**
 * FR 3, owner decision 2026-12-12 (Q3, option а): «Додати до правила» is offered only when the new rule differs from an
 * existing one by the values of one field; identical conditions keep the warning about a duplicate.
 */
export async function offerFor(
  tx: RulesTx,
  deps: Pick<RuleDeps, "categories" | "accounts">,
  householdId: string,
  fresh: RuleFields,
): Promise<OfferResult> {
  const listed = await listRules(tx, deps, householdId);
  const skipped = new Set(listed.filter((l) => l.attention !== null).map((l) => l.rule.id));
  const offer = mergeOffer(
    fresh,
    listed.map((l) => l.rule),
    skipped,
  );
  return offer === null
    ? null
    : { ruleId: offer.ruleId, field: offer.field, addedValues: offer.addedValues, values: offer.values };
}

export type AddValuesResult =
  | {
      readonly kind: "ok";
      readonly rule: StoredRule;
      readonly audit: AuditHandOff;
    }
  | { readonly kind: "not-found" }
  /** The new rule can no longer be added to this rule (it, or the rules between, changed). */
  | { readonly kind: "stale" };

/** FR 3: the values of the new rule go into the existing rule; no separate rule is created. */
export async function addValuesToRule(
  tx: RulesTx,
  deps: Pick<RuleDeps, "categories" | "accounts">,
  input: {
    readonly householdId: string;
    readonly actorAccountId: string;
    readonly ruleId: string;
    readonly fresh: RuleFields;
  },
): Promise<AddValuesResult> {
  await tx.lockRules(input.householdId);
  const listed = await listRules(tx, deps, input.householdId);
  const current = listed.find((l) => l.rule.id === input.ruleId)?.rule;
  if (!current) return { kind: "not-found" };
  const skipped = new Set(listed.filter((l) => l.attention !== null).map((l) => l.rule.id));
  const offer = mergeOffer(
    input.fresh,
    listed.map((l) => l.rule),
    skipped,
  );
  if (offer === null || offer.ruleId !== input.ruleId) return { kind: "stale" };
  const next: StoredRule = { ...current, conditions: [...offer.conditions], version: current.version + 1 };
  await tx.updateRule(input.householdId, next, conditionKey(next));
  const audit = ruleAudit(input.actorAccountId, current, next);
  await tx.enqueueAudit(input.householdId, audit);
  return { kind: "ok", rule: next, audit };
}

/** A stable id of a group for the response: the hash of its key (the key lists the rule ids, which the client has). */
export const groupId = (ruleIds: readonly string[]): string =>
  createHash("sha256").update(groupKey(ruleIds)).digest("hex").slice(0, 32);
