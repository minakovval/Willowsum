// A fact with its basis (ENG-06 FR 7): one decision, valid for a whole table or a group of records. `field`, `basis`
// and `because` are codes of closed sets. `value` and the variants are a code or the file's content, so a rule is never
// safe for logs or reports.
import { DomainError } from "@willowsum/domain-kernel";

import type { TextBasis } from "../text/read-text.ts";

/** The text reading's «доказ», «сильний знак», «не з'ясовано», and the person's answer. */
export type Basis = TextBasis | "person";
const BASES: readonly Basis[] = ["proof", "strong", "person", "open"];

/** Why a variant was chosen or rejected. */
export const BECAUSE = [
  "header-word",
  "header-contradicts",
  "cell-shape",
  "cell-does-not-read",
  "balance-chain",
  "chain-breaks",
  "printed-rate",
  "opening-closing-balance",
  "printed-total",
  "date-order",
  "printed-code",
  "printed-sign",
  "direction-word",
  "state-column",
  "chosen-account",
  "same-number",
  "single-candidate",
  "several-readings",
  "row-counter",
  "running-total",
  "no-column",
  "no-proof",
  /** FR 5: both signs in one column of sums on a money account; taken as printed, not proven. */
  "both-signs",
  "person-answer",
  "one-reading",
  "same-both-ways",
  "currency-without-fraction",
  "other-column",
  "excel-number",
  "conflicting-notation",
  "month-name",
  "year-first",
  "statement-period",
  "second-date-column",
  "same-in-all-rows",
] as const;
export type Because = (typeof BECAUSE)[number];

/** What a rule can be about: the role of a column, a field of an operation, or how a column writes numbers. */
export const RULE_FIELDS = [
  "role",
  "date",
  "amount",
  "direction",
  "currency",
  "account",
  "state",
  "description",
  "number",
  "primary-date",
  "balance-meaning",
] as const;
export type RuleField = (typeof RULE_FIELDS)[number];

export interface Rejected<R extends string> {
  readonly value: R;
  readonly because: Because;
}

export interface Rule<R extends string = string> {
  readonly field: RuleField;
  /** Null exactly when the basis is `open`. A code or the file's content: never safe for logs or reports. */
  readonly value: R | null;
  readonly basis: Basis;
  readonly because: Because;
  readonly rejected: readonly Rejected<R>[];
  /** Variants nothing excludes: the choices of an open field, or what a strong sign only outweighs. */
  readonly alive: readonly R[];
}

export type FactsErrorCode =
  | "RULE_INVALID"
  | "COLUMNS_INCOMPLETE"
  | "NOT_AN_OPERATION"
  | "NO_SUCH_OPERATION"
  | "LINE_MISSING"
  | "FIELD_WITHOUT_RULE"
  | "REFERENCE_NOT_PRINTED"
  | "CHAIN_RECORD_INVALID"
  | "TOO_MANY_RULES"
  | "FILE_FACTS_INCOMPLETE";

export class FactsError extends DomainError {
  /** The record or column concerned; never a value of the file. */
  readonly at: number | null;

  constructor(code: FactsErrorCode, at: number | null = null) {
    super(code, "The facts of the file are incomplete or contradict themselves");
    this.at = at;
  }
}

export type RuleInput<R extends string> = Omit<Rule<R>, "rejected" | "alive"> &
  Partial<Pick<Rule<R>, "rejected" | "alive">>;

/** The only way to a rule. Returns a frozen copy. */
export function makeRule<R extends string>(input: RuleInput<R>): Rule<R> {
  const { field, value, basis, because } = input;
  const rejected = Object.freeze(
    (input.rejected ?? []).map((v) => Object.freeze({ value: v.value, because: v.because })),
  );
  const alive = Object.freeze([...(input.alive ?? [])]);
  const variants = [...alive, ...rejected.map((v) => v.value)];
  if (value !== null) variants.push(value);
  const valid =
    RULE_FIELDS.includes(field) &&
    BASES.includes(basis) &&
    [because, ...rejected.map((v) => v.because)].every((code) => BECAUSE.includes(code)) &&
    (basis === "open" ? value === null && alive.length > 0 : value !== null) &&
    // ENG-06 FR 11: a single candidate without a proof stays open. A proof or an answer is its own reason.
    (basis === "open" || because !== "single-candidate") &&
    // A proof or an answer leaves nothing else alive.
    (basis === "strong" || basis === "open" || alive.length === 0) &&
    new Set(variants).size === variants.length;
  if (!valid) throw new FactsError("RULE_INVALID");
  return Object.freeze({ field, value, basis, because, rejected, alive });
}
