// The role of every column of a table, with its basis and the rejected roles (ENG-06 FR 7).
import { FactsError, makeRule, type Rule } from "./rule.ts";

export const COLUMN_ROLES = [
  "date",
  "posting-date",
  "description",
  "amount",
  /** «Сума в <валюта>» next to «Сума» (ENG-06 FR 9). */
  "amount-in-currency",
  "debit",
  "credit",
  "direction",
  "balance",
  "currency",
  "account",
  "state",
  "fee",
  "quantity",
  "price",
  "row-number",
  /** «не використано» (ENG-06 FR 8). */
  "unused",
] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];

/** By column index. */
export type ColumnFacts = readonly Rule<ColumnRole>[];

/** Requires every column from 0 to `columns - 1` exactly once, so none is silently missing. */
export function columnFacts(
  columns: number,
  facts: readonly { readonly column: number; readonly rule: Rule<ColumnRole> }[],
): ColumnFacts {
  if (!Number.isInteger(columns) || columns < 1 || facts.length !== columns) {
    throw new FactsError("COLUMNS_INCOMPLETE");
  }
  const byColumn = new Map<number, Rule<ColumnRole>>();
  for (const { column, rule } of facts) {
    if (!Number.isInteger(column) || column < 0 || column >= columns || byColumn.has(column)) {
      throw new FactsError("COLUMNS_INCOMPLETE", column);
    }
    const roles = [rule.value, ...rule.alive, ...rule.rejected.map((v) => v.value)];
    const known = roles.every((role) => role === null || COLUMN_ROLES.includes(role));
    if (rule.field !== "role" || !known) throw new FactsError("RULE_INVALID", column);
    byColumn.set(column, makeRule(rule));
  }
  return Object.freeze(Array.from({ length: columns }, (_, column) => byColumn.get(column)!));
}
