import { isCurrencyCode, Money } from "@willowsum/domain-kernel";
import {
  compareAcceptance,
  deriveSuggestions,
  type DerivationRow,
  type Orderable,
  type SuggestionCondition,
} from "./history-derivation.ts";
import { conditionKey, ruleMatches, type RuleCondition, type RuleMatcher } from "./rule.ts";

/**
 * The checks of the suggestions and their acceptance (BUD-21@PoC FR 18–20, FR 22, FR 23; wave 2 row 237). Pure: no
 * clock, no I/O; integers only (a share is a pair of counts, the client shows it as a percentage).
 */

/** FR 18: under this many checked rows (with a category or a transfer mark) the history is too short for the check. */
export const HISTORY_CHECK_MIN_ROWS = 50;
/** FR 18: the check covers at most this many latest months of the array that have rows before them. */
export const HISTORY_CHECK_MAX_MONTHS = 12;
/** FR 19: the warning about descriptions needs at least this many transactions imported from statements. */
export const DESCRIPTIONS_CHECK_MIN = 50;

/**
 * FR 18: the rolling monthly check on the history — the coverage (`covered` of `rows`) and the agreement (`agreeing` of
 * `covered`), over every checked month together.
 */
export type HistoryCheck =
  | {
      readonly status: "ready";
      /** The checked rows: those of the checked months. */
      readonly rows: number;
      /** Of them, the rows a rule derived from the rows dated before their month gave a category. */
      readonly covered: number;
      /** Of the covered, the rows whose category is the user's. */
      readonly agreeing: number;
      /**
       * The checked months: each calendar month with rows before it, the latest 12 at most. Absent — a check stored
       * before the rolling one (it tested the latest 20 % of the rows on rules from the earlier 80 %).
       */
      readonly months?: number;
      /** BUD-21@main-flows FR 6: the 80/20 check of the same array; absent — a check stored before it. */
      readonly split?: HistorySplitCheck;
    }
  | {
      readonly status: "too_short";
      readonly rows: number;
      readonly months?: number;
      readonly split?: HistorySplitCheck;
    };

/** BUD-21@main-flows FR 6: under this many rows in the validation part the history is too short for the check. */
export const HISTORY_SPLIT_MIN_ROWS = 50;
/** BUD-21@main-flows FR 6: the early part (learning) is this share of the array, in percent, rounded down. */
export const HISTORY_SPLIT_LEARN_PERCENT = 80;

/**
 * BUD-21@main-flows FR 6: the early 80 % of the rows (by date) teach, the late 20 % validate. `rows` is the size of the
 * validation part; `from`/`to` its period (ISO dates; null for an empty array). Counts only — the client shows shares.
 */
export type HistorySplitCheck =
  | {
      readonly status: "ready";
      readonly rows: number;
      /** Of the validation rows, those the confident rules of the learning part gave a category. */
      readonly covered: number;
      /** Of the covered, those whose category is the user's. */
      readonly agreeing: number;
      readonly from: string;
      readonly to: string;
    }
  | {
      readonly status: "too_short";
      readonly rows: number;
      readonly from: string | null;
      readonly to: string | null;
    };

/** A suggestion's conditions as a rule's (an amount as Money in its currency). */
export function ruleConditions(conditions: readonly SuggestionCondition[]): RuleCondition[] {
  return conditions.map((c) =>
    c.field === "amount" ? { ...c, value: Money.of(c.value.amount, c.value.currency) } : { ...c },
  );
}

/** FR 20, FR 23: the canonical key of a suggestion's conditions — the same as `conditionKey` of a rule with them. */
export function suggestionKey(conditions: readonly SuggestionCondition[]): string {
  return conditionKey({ conditions: ruleConditions(conditions), accountIds: [] });
}

/** A row of the file as a rule reads it; a row without a currency matches no «Сума» condition (BR «суми»). */
function rowMatches(matcher: RuleMatcher, row: DerivationRow): boolean {
  const amount = row.currency !== null && isCurrencyCode(row.currency) ? row.currency : null;
  if (amount === null && matcher.conditions.some((c) => c.field === "amount")) return false;
  return ruleMatches(matcher, {
    merchant: row.merchant,
    description: row.description,
    // No «Сума» condition reads it when the row has no currency (above).
    amount: Money.of(row.amount, amount ?? "EUR"),
    accountId: row.accountId ?? "",
  });
}

/** The rows by date, then by the file's row — as the engine orders them (FR 15). */
const byDate = (a: DerivationRow, b: DerivationRow) =>
  (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || a.row - b.row;

/** A rule of the check: a confident suggestion's conditions and category, in the suggestions' order. */
function checkRules(rows: readonly DerivationRow[], transferCategoryId: string | null) {
  return deriveSuggestions(rows, transferCategoryId)
    .filter((s) => s.kind === "confident")
    .map((s) => ({
      matcher: { conditions: ruleConditions(s.conditions), accountIds: [] },
      categoryId: s.categoryId,
    }));
}

/**
 * FR 18, AC20: the rolling check by months. Each calendar month of the array that has rows before it is checked — the
 * latest 12 such months at most: the rules derived from every row dated before the month starts (the confident
 * suggestions, the ones selected by default — FR 21 — in their order, FR 20) are applied to the month's rows, each row
 * taking the category of the first rule that matches. The coverage and the agreement are counted over the checked rows
 * of all those months together; under 50 checked rows the history is too short. The suggestions themselves are always
 * derived from the whole array.
 */
export function historyCheck(
  rows: readonly DerivationRow[],
  transferCategoryId: string | null = null,
): HistoryCheck {
  const sorted = [...rows].sort(byDate);
  const months = [...new Set(sorted.map((r) => r.date.slice(0, 7)))];
  // The first month has nothing before it; of the rest, the latest 12.
  const checked = months.slice(1).slice(-HISTORY_CHECK_MAX_MONTHS);
  let tested = 0;
  let covered = 0;
  let agreeing = 0;
  const plan: { readonly before: number; readonly rows: readonly DerivationRow[] }[] = [];
  for (const month of checked) {
    const before = sorted.findIndex((r) => r.date.slice(0, 7) >= month);
    const own = sorted.filter((r) => r.date.slice(0, 7) === month);
    plan.push({ before, rows: own });
    tested += own.length;
  }
  if (tested < HISTORY_CHECK_MIN_ROWS) return { status: "too_short", rows: tested, months: checked.length };
  for (const { before, rows: own } of plan) {
    const rules = checkRules(sorted.slice(0, before), transferCategoryId);
    for (const row of own) {
      const rule = rules.find((r) => rowMatches(r.matcher, row));
      if (!rule) continue;
      covered += 1;
      if (rule.categoryId === row.categoryId) agreeing += 1;
    }
  }
  return { status: "ready", rows: tested, covered, agreeing, months: checked.length };
}

/**
 * BUD-21@main-flows FR 6, AC5, AC6, AC8: the array by date (then by the file's row); the early 80 % (rounded down) of
 * its rows teach, the late 20 % validate. The confident rules of the learning part only (an unconfident rule never
 * becomes a rule, so it neither covers nor agrees), each validation row taking the category of the first rule that
 * matches, as the engine orders them. Under 50 validation rows the history is too short — no numbers, the period is
 * still known. Deterministic: the same rows in any order give the same result.
 */
export function historySplitCheck(
  rows: readonly DerivationRow[],
  transferCategoryId: string | null = null,
): HistorySplitCheck {
  const sorted = [...rows].sort(byDate);
  const learnCount = Math.floor((sorted.length * HISTORY_SPLIT_LEARN_PERCENT) / 100);
  const learning = sorted.slice(0, learnCount);
  const validation = sorted.slice(learnCount);
  const from = validation[0]?.date ?? null;
  const to = validation[validation.length - 1]?.date ?? null;
  if (validation.length < HISTORY_SPLIT_MIN_ROWS || from === null || to === null)
    return { status: "too_short", rows: validation.length, from, to };
  const rules = checkRules(learning, transferCategoryId);
  let covered = 0;
  let agreeing = 0;
  for (const row of validation) {
    const rule = rules.find((r) => rowMatches(r.matcher, row));
    if (!rule) continue;
    covered += 1;
    if (rule.categoryId === row.categoryId) agreeing += 1;
  }
  return { status: "ready", rows: validation.length, covered, agreeing, from, to };
}

/**
 * FR 19, AC21: «описи у файлі, схоже, відрізняються від описів банку» — at least 50 transactions of the space imported
 * from statements, and all the suggestions together match under 10 % of them.
 */
export function descriptionsDiffer(imported: number, matchedImported: number): boolean {
  return imported >= DESCRIPTIONS_CHECK_MIN && matchedImported * 10 < imported;
}

/** A rule of the space as FR 20 compares a suggestion with it. */
export interface ExistingRule extends RuleMatcher {
  readonly id: string;
  readonly position: number;
  readonly categoryId: string;
}

/**
 * FR 20, AC22, AC23: a suggestion against the space's rules — `same` (a rule with the same conditions and category:
 * the suggestion is not shown), the first rule by priority with the same conditions and another category (shown,
 * marked as conflicting with it and not selected), or null.
 */
export function againstRules(
  key: string,
  categoryId: string,
  rules: readonly ExistingRule[],
): "same" | ExistingRule | null {
  const same = rules.filter((r) => conditionKey(r) === key).sort((a, b) => a.position - b.position);
  if (same.some((r) => r.categoryId === categoryId)) return "same";
  return same[0] ?? null;
}

/** FR 22, FR 20, AC26: the accepted suggestions in the order their rules take below the existing ones. */
export function acceptanceOrder<S extends Orderable>(accepted: readonly S[]): S[] {
  return [...accepted].sort(compareAcceptance);
}
