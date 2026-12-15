import {
  categoryAllowed,
  conditionKey,
  refusal,
  type CategorizableFacts,
  type RuleCondition,
} from "../domain/index.ts";
import {
  checkRule,
  createRule,
  deleteRule,
  type AuditHandOff,
  type RuleDeps,
  type RuleFields,
  type RulesTx,
} from "./rules.ts";
import type { TransactionFactsPort } from "./transaction-categories.ts";

/**
 * «Запам'ятати: <мерчант> → <категорія>» in «До розбору» (BUD-12@PoC FR 14, row D4 part 2). One operation: the rule
 * «Мерчант дорівнює <назва>» → the category (the same rule again when the space has it — no second one), the category set
 * on the group's queued transactions whose category was not set by hand (BUD-14 FR 9), and the confirmation of all of
 * them (module transactions); `confirmed` says how many. Its «Скасувати» (24 hours after the run, BUD-12 FR 6, once)
 * puts back every transaction still at the version the confirmation left — its category and its place in the queue —
 * and removes the rule when the run made it and nobody changed it; a transaction changed since is not put back and is
 * counted (`notRestored`).
 *
 * Atomic: the confirmation (module transactions, rows locked) runs `between` — this module's transaction with the rule,
 * the categories, the run and its audit jobs — before it commits, so a failure of either side leaves neither. Two
 * requests for one group meet at the rows' locks: the second finds nothing queued, confirms none and finds the rule.
 */
export const REVIEW_RULE_UNDO_MS = 24 * 60 * 60 * 1000;

export interface ReviewRuleRun {
  readonly id: string;
  readonly actorAccountId: string;
  readonly merchantId: string;
  readonly ruleId: string;
  readonly ruleCreated: boolean;
  readonly categoryId: string;
  readonly status: "completed" | "undone";
  readonly confirmed: number;
  readonly categorized: number;
  readonly restored: number | null;
  readonly notRestored: number | null;
  readonly ruleRemoved: boolean | null;
  /** Epoch ms of the run. */
  readonly createdAt: number;
}

export interface ReviewRuleItem {
  readonly transactionId: string;
  /** The transaction's version after the confirmation (module transactions). */
  readonly afterVersion: number;
  readonly categoryChanged: boolean;
  readonly beforeCategoryId: string | null;
  readonly beforeSource: "manual" | "file" | "rule" | "merchant" | "bank" | "dictionary" | "none" | null;
  readonly beforeRuleId: string | null;
  /** The version of the category row after the run set it; null — not changed by the run. */
  readonly afterCategoryVersion: number | null;
}

/** What the run did to one transaction's category. */
export interface CategoryApplied {
  readonly transactionId: string;
  readonly beforeCategoryId: string | null;
  readonly beforeSource: "manual" | "file" | "rule" | "merchant" | "bank" | "dictionary" | "none";
  readonly beforeRuleId: string | null;
  readonly afterCategoryVersion: number;
}

/** The runs' part of the categorization schema, in one transaction of the module (adapters/db/review-rules.ts). */
export interface ReviewRulesTx {
  insertRun(
    householdId: string,
    run: {
      id: string;
      actorAccountId: string;
      merchantId: string;
      ruleId: string;
      ruleCreated: boolean;
      categoryId: string;
      confirmed: number;
      categorized: number;
      at: number;
    },
  ): Promise<void>;
  insertItems(
    householdId: string,
    runId: string,
    items: readonly { id: string; afterVersion: number; applied: CategoryApplied | null }[],
  ): Promise<void>;
  /** A run of the space; `lock` holds its row until the transaction ends. */
  run(householdId: string, id: string, lock?: boolean): Promise<ReviewRuleRun | null>;
  items(householdId: string, runId: string): Promise<readonly ReviewRuleItem[]>;
  markUndone(
    householdId: string,
    id: string,
    undo: { actorAccountId: string; restored: number; notRestored: number; ruleRemoved: boolean; at: number },
  ): Promise<void>;
  applyRuleCategory(
    householdId: string,
    ids: readonly string[],
    categoryId: string,
    ruleId: string,
  ): Promise<readonly CategoryApplied[]>;
  restoreCategories(householdId: string, items: readonly ReviewRuleItem[]): Promise<number>;
}

/** This module's transaction as the operation uses it. */
export interface ReviewRuleTx {
  readonly rules: RulesTx;
  readonly runs: ReviewRulesTx;
}

/** Module merchants' `ReviewGroupDirectory`, by shape. */
export interface ReviewRuleGroups {
  groupOf(
    householdId: string,
    groupId: string,
  ): Promise<{ readonly name: string; readonly merchantKeys: readonly string[] } | null>;
}

/** Module transactions' `ReviewConfirmations`, by shape. */
export interface ReviewRuleConfirmations {
  confirmGroup(
    householdId: string,
    merchantKeys: readonly string[],
    between: (confirmed: readonly { id: string; version: number }[]) => Promise<void>,
  ): Promise<readonly { id: string; version: number }[]>;
  reopen(
    householdId: string,
    items: readonly { id: string; version: number }[],
    between: (restored: readonly { id: string; version: number }[]) => Promise<void>,
  ): Promise<{
    readonly restored: readonly { id: string; version: number }[];
    readonly notRestored: readonly string[];
  }>;
}

export interface ReviewRulePorts {
  readonly groups: ReviewRuleGroups;
  readonly confirmations: ReviewRuleConfirmations;
  readonly facts: TransactionFactsPort;
  readonly deps: Pick<RuleDeps, "categories" | "accounts">;
  /** The space's categorization transaction (the HTTP context's `inHousehold`). */
  readonly inTx: <T>(run: (tx: ReviewRuleTx) => Promise<T>) => Promise<T>;
  readonly now: () => number;
  readonly newId: () => string;
}

export type RememberResult =
  | {
      readonly kind: "ok";
      readonly run: ReviewRuleRun | null;
      readonly ruleId: string;
      readonly ruleCreated: boolean;
      readonly confirmed: number;
      readonly audit: readonly AuditHandOff[];
    }
  | { readonly kind: "not-found" }
  | { readonly kind: "category-not-found" }
  | { readonly kind: "limit" };

/** The rule's one condition: the merchant shown equals the group's name. */
export const merchantCondition = (name: string): RuleCondition[] => [
  { field: "merchant", operator: "equals", value: name },
];

class Stop extends Error {
  readonly result: RememberResult;
  constructor(result: RememberResult) {
    super("review-rule stopped");
    this.result = result;
  }
}

export async function rememberGroupRule(
  ports: ReviewRulePorts,
  input: {
    readonly householdId: string;
    readonly actorAccountId: string;
    readonly groupId: string;
    readonly categoryId: string;
  },
): Promise<RememberResult> {
  const { householdId } = input;
  const group = await ports.groups.groupOf(householdId, input.groupId);
  if (group === null) return { kind: "not-found" };
  const category = await ports.deps.categories.category(householdId, input.categoryId);
  if (!categoryAllowed(category)) return { kind: "category-not-found" };
  const fields: RuleFields = {
    conditions: merchantCondition(group.name),
    accountIds: [],
    categoryId: input.categoryId,
    enabled: true,
    tags: [],
  };
  if ((await checkRule(ports.deps, householdId, fields)) !== null) return { kind: "category-not-found" };
  try {
    let out: Extract<RememberResult, { kind: "ok" }> | null = null;
    await ports.confirmations.confirmGroup(householdId, group.merchantKeys, async (confirmed) => {
      const ids = confirmed.map((c) => c.id);
      // Transfer sides and split transactions take no category; they are confirmed all the same (as a group's
      // «Підтвердити» does) — the facts are read here, the rows held by the confirmation's transaction.
      const facts =
        ids.length === 0 ? new Map<string, CategorizableFacts>() : await ports.facts.facts(householdId, ids);
      const categorizable = ids.filter((id) => {
        const f = facts.get(id);
        return f !== undefined && refusal(f) === null;
      });
      out = await ports.inTx(async ({ rules, runs }) => {
        await rules.lockRules(householdId);
        const existing = (await rules.rules(householdId)).find(
          (r) =>
            r.enabled &&
            r.categoryId === input.categoryId &&
            r.tags.length === 0 &&
            conditionKey(r) === conditionKey(fields),
        );
        const audit: AuditHandOff[] = [];
        let ruleId: string;
        let ruleCreated = false;
        if (existing) ruleId = existing.id;
        else {
          const made = await createRule(rules, {
            householdId,
            actorAccountId: input.actorAccountId,
            id: ports.newId(),
            fields,
          });
          if (made.kind === "limit") throw new Stop({ kind: "limit" });
          if (made.kind !== "ok") throw new Error("rule not created");
          ruleId = made.rule.id;
          ruleCreated = true;
          if (made.audit) audit.push(made.audit);
        }
        if (confirmed.length === 0 && !ruleCreated)
          return { kind: "ok" as const, run: null, ruleId, ruleCreated, confirmed: 0, audit };
        const applied = await runs.applyRuleCategory(householdId, categorizable, input.categoryId, ruleId);
        const appliedBy = new Map(applied.map((a) => [a.transactionId, a]));
        const runId = ports.newId();
        const at = ports.now();
        await runs.insertRun(householdId, {
          id: runId,
          actorAccountId: input.actorAccountId,
          merchantId: input.groupId,
          ruleId,
          ruleCreated,
          categoryId: input.categoryId,
          confirmed: confirmed.length,
          categorized: applied.length,
          at,
        });
        await runs.insertItems(
          householdId,
          runId,
          confirmed.map((c) => ({ id: c.id, afterVersion: c.version, applied: appliedBy.get(c.id) ?? null })),
        );
        const entry = runAudit(input.actorAccountId, runId, "create", [
          { field: "count", before: null, after: String(confirmed.length) },
          { field: "changed", before: null, after: String(applied.length) },
          { field: "categoryId", before: null, after: input.categoryId },
          { field: "ruleId", before: null, after: ruleId },
        ]);
        await rules.enqueueAudit(householdId, entry);
        audit.push(entry);
        return {
          kind: "ok" as const,
          run: {
            id: runId,
            actorAccountId: input.actorAccountId,
            merchantId: input.groupId,
            ruleId,
            ruleCreated,
            categoryId: input.categoryId,
            status: "completed" as const,
            confirmed: confirmed.length,
            categorized: applied.length,
            restored: null,
            notRestored: null,
            ruleRemoved: null,
            createdAt: at,
          },
          ruleId,
          ruleCreated,
          confirmed: confirmed.length,
          audit,
        };
      });
    });
    return out ?? { kind: "not-found" };
  } catch (error) {
    if (error instanceof Stop) return error.result;
    throw error;
  }
}

function runAudit(
  actorAccountId: string,
  runId: string,
  action: "create" | "update",
  changes: readonly {
    field: "count" | "changed" | "categoryId" | "ruleId" | "status" | "restored" | "notRestored";
    before: string | null;
    after: string | null;
  }[],
): AuditHandOff {
  return {
    key: `categorization.review-rule-run:${runId}:${action}`,
    actorAccountId,
    entity: "categorization.rule-run",
    entityId: runId,
    action,
    changes: changes.map((c) => ({ ...c, sensitive: false })),
  };
}

export type UndoReviewRuleResult =
  | {
      readonly kind: "ok";
      readonly run: ReviewRuleRun;
      readonly audit: readonly AuditHandOff[];
    }
  | { readonly kind: "not-found" }
  | { readonly kind: "expired" }
  | { readonly kind: "undone" };

class UndoStop extends Error {
  readonly result: UndoReviewRuleResult;
  constructor(result: UndoReviewRuleResult) {
    super("review-rule undo stopped");
    this.result = result;
  }
}

/** «Скасувати»: see `REVIEW_RULE_UNDO_MS`. */
export async function undoReviewRule(
  ports: ReviewRulePorts,
  input: { readonly householdId: string; readonly actorAccountId: string; readonly runId: string },
): Promise<UndoReviewRuleResult> {
  const { householdId } = input;
  const found = await ports.inTx(({ runs }) => runs.run(householdId, input.runId));
  if (found === null) return { kind: "not-found" };
  if (found.status === "undone") return { kind: "undone" };
  if (ports.now() > found.createdAt + REVIEW_RULE_UNDO_MS) return { kind: "expired" };
  const items = await ports.inTx(({ runs }) => runs.items(householdId, input.runId));
  try {
    let out: Extract<UndoReviewRuleResult, { kind: "ok" }> | null = null;
    await ports.confirmations.reopen(
      householdId,
      items.map((i) => ({ id: i.transactionId, version: i.afterVersion })),
      async (restored) => {
        out = await ports.inTx(async ({ rules, runs }) => {
          // The run's row is held: a second «Скасувати» waits here and then finds the run undone.
          const run = await runs.run(householdId, input.runId, true);
          if (run === null) throw new UndoStop({ kind: "not-found" });
          if (run.status === "undone") throw new UndoStop({ kind: "undone" });
          const back = new Set(restored.map((r) => r.id));
          await runs.restoreCategories(
            householdId,
            items.filter((i) => back.has(i.transactionId)),
          );
          const audit: AuditHandOff[] = [];
          let ruleRemoved = false;
          if (run.ruleCreated) {
            await rules.lockRules(householdId);
            const rule = (await rules.rules(householdId)).find((r) => r.id === run.ruleId);
            // The rule goes only while it is as the run made it (never edited: version 1).
            if (rule && rule.version === 1) {
              const removed = await deleteRule(rules, {
                householdId,
                actorAccountId: input.actorAccountId,
                id: run.ruleId,
              });
              if (removed.kind === "ok") {
                ruleRemoved = true;
                audit.push(removed.audit);
              }
            }
          }
          const notRestored = items.length - restored.length;
          await runs.markUndone(householdId, input.runId, {
            actorAccountId: input.actorAccountId,
            restored: restored.length,
            notRestored,
            ruleRemoved,
            at: ports.now(),
          });
          const entry = runAudit(input.actorAccountId, input.runId, "update", [
            { field: "status", before: "completed", after: "undone" },
            { field: "restored", before: null, after: String(restored.length) },
            { field: "notRestored", before: null, after: String(notRestored) },
          ]);
          await rules.enqueueAudit(householdId, entry);
          audit.push(entry);
          return {
            kind: "ok" as const,
            run: { ...run, status: "undone" as const, restored: restored.length, notRestored, ruleRemoved },
            audit,
          };
        });
      },
    );
    return out ?? { kind: "not-found" };
  } catch (error) {
    if (error instanceof UndoStop) return error.result;
    throw error;
  }
}

/** One run as «Скасувати» sees it: available for 24 hours after the run, once. */
export function undoOf(run: ReviewRuleRun, now: number): { available: boolean; until: number } {
  const until = run.createdAt + REVIEW_RULE_UNDO_MS;
  return { available: run.status === "completed" && now <= until, until };
}

export async function readReviewRule(
  ports: Pick<ReviewRulePorts, "inTx">,
  householdId: string,
  runId: string,
): Promise<ReviewRuleRun | null> {
  return ports.inTx(({ runs }) => runs.run(householdId, runId));
}
