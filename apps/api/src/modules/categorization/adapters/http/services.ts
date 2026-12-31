import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import { logEvent } from "../../../../platform/telemetry/signals.ts";
import type { AuditLog } from "../../../audit/index.ts";
import type { CategoryDirectory } from "../../../categories/index.ts";
import {
  applyAudit,
  applyHandOff,
  type AuditHandOff,
  type CategoryAudit,
  type CategoryHandOff,
  type DerivationDeps,
  type HistoryRowsSource,
  type HistorySourceRow,
  type ReviewQueueState,
  type RuleDeps,
  type ReviewRuleConfirmations,
  type ReviewRuleGroups,
  type RulesAuditLog,
  type SetDeps,
} from "../../application/index.ts";

const BRAND = Symbol("willowsum-categorization-services");

/**
 * What the API process wires for the categorization routes (src/api.ts → `ctx.services`): module transactions'
 * lookup, module categories' directory (FR 9) and the audit log. Every port takes the caller's space.
 */
export interface CategorizationServices {
  readonly [BRAND]: true;
  readonly deps: SetDeps;
  readonly audit: CategoryAudit;
  /** BUD-14 b: the ports of the category rules; absent — the rule routes answer 500. */
  readonly rules: { readonly deps: RuleDeps } | null;
  readonly rulesAudit: RulesAuditLog;
  /** FR 7 «Показати»: the newest transactions of a space a rule's conditions are matched against. */
  readonly scanMax: number;
  /** FR 7, AC6: the time of a run and of «Відмінити» (7 days). */
  readonly clock: { now(): number };
  /** BUD-21 c: the derivation of rules from history files; absent — its routes answer 500. */
  readonly derivations: DerivationDeps | null;
  /**
   * BUD-21 FR 22 (row 237): the release flag `categorization.rules` of the space — the acceptance makes rules, so its
   * routes (feature `categorization.history-rules`, whose flag does not require it) are not found with it off.
   */
  readonly rulesEnabled: (householdId: string) => Promise<boolean>;
  /**
   * BUD-14 FR 18: the release flag `categorization.import-categories` of the space — with it off the run over the
   * uncategorized takes the rules only, as an import does (worker, `importEnabled`).
   */
  readonly importEnabled: (householdId: string) => Promise<boolean>;
  /** BUD-12 FR 14: «Запам'ятати» of «До розбору»; absent — its routes answer 500. */
  readonly reviewRule: ReviewRulePortsOf | null;
  /** The release flag `transactions.review` of the space (the queue «До розбору»); off — its routes are not found. */
  readonly reviewEnabled: (householdId: string) => Promise<boolean>;
}

/** BUD-12 FR 14: module merchants' group directory and module transactions' confirmations. */
export interface ReviewRulePortsOf {
  readonly groups: ReviewRuleGroups;
  readonly confirmations: ReviewRuleConfirmations;
  readonly newId?: () => string;
  /** BUD-21@main-flows FR 13: the queue's state of a transaction; absent — the question's routes answer 500. */
  readonly queue?: ReviewQueueState;
  /** BUD-21@main-flows FR 5, FR 13: the space's learning set as rows; absent — the question's routes answer 500. */
  readonly learning?: (householdId: string) => Promise<readonly HistorySourceRow[]>;
}

/** BUD-21 c, FR 16: what the derivation of rules needs besides the rules' ports. */
export interface HistoryPorts {
  readonly source: HistoryRowsSource;
  readonly newId: () => string;
  readonly transfers: Pick<CategoryDirectory, "serviceCategory">;
}

/** BUD-21 FR 16 (row 236): the id of the space's «Переказ» (module categories writes the system tree if missing). */
export const transferCategoryOf =
  (transfers: Pick<CategoryDirectory, "serviceCategory">) =>
  async (householdId: string): Promise<string | null> =>
    (await transfers.serviceCategory(householdId, "transfer"))?.id ?? null;

/** The space's tree as `key → id` of the category its transactions take: a merged-away one gives its target
 * (BUD-01 FR 4). */
export function systemCategoriesOf(list: CategoryDirectory["categories"]) {
  return async (householdId: string): Promise<ReadonlyMap<string, string>> => {
    const all = await list(householdId);
    const byId = new Map(all.map((c) => [c.id, c]));
    const keys = new Map<string, string>();
    for (const c of all) {
      if (c.systemKey === null) continue;
      let target = c;
      for (let hops = 0; target.state === "retired" && target.mergedInto !== null && hops < 10; hops += 1) {
        const next = byId.get(target.mergedInto);
        if (!next) break;
        target = next;
      }
      if (target.state !== "retired") keys.set(c.systemKey, target.id);
    }
    return keys;
  };
}

/** BUD-14 FR 7: a rule's matches look at the newest 20 000 transactions of the space (a bound on one request). */
export const RULE_SCAN_MAX = 20_000;

export function createCategorizationServices(options: {
  readonly transactions: SetDeps["transactions"];
  /** `categories` (the tree) — for the bank's category and the dictionary of FR 18; absent — they give nothing. */
  readonly categories: SetDeps["categories"] & Partial<Pick<CategoryDirectory, "categories">>;
  readonly audit: Pick<AuditLog, "record">;
  /** BUD-14 b: module accounts' directory, module merchants' names, module transactions' rule inputs. */
  readonly rules?: Omit<RuleDeps, "categories">;
  readonly scanMax?: number;
  readonly clock?: { now(): number };
  /**
   * BUD-21 c: module import-sessions' history batches (needs `rules` for the merchants' names); `transfers` — module
   * categories' directory for the service category «Переказ» of the transfer rows (BUD-21 FR 16, row 236).
   */
  readonly history?: HistoryPorts;
  /** BUD-12 FR 14: «Запам'ятати» of «До розбору» (needs `rules`). */
  readonly reviewRule?: ReviewRulePortsOf;
  /** The release flags (BUD-21 FR 22: `categorization.rules` for the acceptance); absent — it is off. */
  readonly flags?: { isEnabled(householdId: string, flag: string): Promise<boolean> };
}): CategorizationServices {
  const clock = options.clock ?? { now: () => Date.now() };
  return {
    [BRAND]: true,
    deps: { transactions: options.transactions, categories: options.categories },
    audit: categorizationAudit(options.audit),
    rules: options.rules
      ? {
          deps: {
            ...options.rules,
            categories: options.categories,
            ...(options.categories.categories
              ? { systemCategories: systemCategoriesOf(options.categories.categories) }
              : {}),
          },
        }
      : null,
    rulesAudit: options.audit,
    scanMax: options.scanMax ?? RULE_SCAN_MAX,
    clock,
    derivations:
      options.history && options.rules
        ? {
            source: options.history.source,
            merchants: options.rules.merchants,
            transferCategory: transferCategoryOf(options.history.transfers),
            now: () => clock.now(),
            newId: options.history.newId,
            failed: derivationFailed,
          }
        : null,
    reviewRule: options.reviewRule ?? null,
    reviewEnabled: async (householdId) =>
      options.flags ? options.flags.isEnabled(householdId, "transactions.review") : false,
    rulesEnabled: async (householdId) =>
      options.flags ? options.flags.isEnabled(householdId, "categorization.rules") : false,
    importEnabled: async (householdId) =>
      options.flags ? options.flags.isEnabled(householdId, "categorization.import-categories") : false,
  };
}

/** The services of a categorization route; without them (never in the API process) the route answers 500. */
export function categorizationServices(ctx: ProtectedContext): CategorizationServices {
  const services = ctx.services as Partial<CategorizationServices> | undefined;
  if (!services || services[BRAND] !== true) throw new ApiProblem("INTERNAL");
  return services as CategorizationServices;
}

/**
 * A change of a transaction's category in the space's own log (BUD-01 «Права доступу»: who, when, before and after;
 * П-10): the entity is the transaction's category (its id — the transaction's); category ids and source codes are not
 * personal data. Also the worker's (src/wiring.ts).
 */
export function categorizationAudit(audit: Pick<AuditLog, "record">): CategoryAudit {
  return {
    async record(householdId, handOff, key) {
      await audit.record(householdId, {
        actor:
          handOff.actorAccountId === null ? { kind: "system" } : { kind: "user", id: handOff.actorAccountId },
        channel: handOff.actorAccountId === null ? "system" : "web",
        entity: { type: "categorization.transaction-category", id: handOff.transactionId },
        action: "update",
        changes: [
          { field: "categoryId", before: handOff.before.categoryId, after: handOff.after.categoryId },
          { field: "source", before: handOff.before.source, after: handOff.after.source },
        ]
          .filter((c) => c.before !== c.after)
          .map((c) => ({ ...c, sensitive: false })),
        key,
      });
    },
  };
}

/**
 * ARC-04 FR 2: the audit entry of a committed change, right away — after the categorization transaction. A failure is
 * no failure of the request: the change is made and its job is in the queue, so the worker writes the entry. Logged as
 * `categorization.hand_off_deferred` (WARN, the error class only).
 */
export async function handOffNow(
  audit: CategoryAudit,
  householdId: string,
  handOff: CategoryHandOff | null,
): Promise<void> {
  if (handOff === null) return;
  try {
    await applyHandOff(audit, householdId, handOff);
  } catch (error) {
    logEvent("categorization.hand_off_deferred", "warn", {
      "ws.module": "categorization",
      "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
    });
  }
}

/**
 * The audit entry of a committed change of a rule, right away (ARC-04 FR 2): a failure is no failure of the request —
 * the job `categorization.audit` is in the queue and the worker writes it. Logged as `categorization.hand_off_deferred`.
 */
export async function rulesAuditNow(
  audit: RulesAuditLog,
  householdId: string,
  handOff: AuditHandOff | null,
): Promise<void> {
  if (handOff === null) return;
  try {
    await applyAudit(audit, householdId, handOff);
  } catch (error) {
    logEvent("categorization.hand_off_deferred", "warn", {
      "ws.module": "categorization",
      "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
    });
  }
}

/** BUD-21 FR 30: a derivation ended failed on an internal error — logged by its class only, never a value of the file. */
export function derivationFailed(error: unknown): void {
  logEvent("categorization.history_derivation_failed", "warn", {
    "ws.module": "categorization",
    "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
  });
}
