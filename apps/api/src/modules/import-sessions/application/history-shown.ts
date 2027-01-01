import type { HistoryParse } from "../../file-parsers/index.ts";
import { maskCells } from "../domain/index.ts";
import { maskText } from "./mask-text.ts";

/**
 * ENG-05@engine AC 15: a history file's read as the screen, the answers and the derivation see it — an account value,
 * a value of the transfer or operation-type column and a category show no full account or card number. Two accounts
 * and two values of the transfer or operation-type column never become one: the second with the same mask gets « (2)»,
 * the next « (3)», in the order of the file (all its rows, so a label does not depend on which rows are skipped). Two
 * categories (or subcategories) with one mask become one. An answer and its check speak these labels.
 */
export interface ShownHistory {
  readonly parsed: HistoryParse;
  /** The label of an account value; a label, or a value not of the file, as it is (an earlier answer kept it raw). */
  readonly account: (value: string) => string;
  /** The same for a value of the transfer or operation-type column. */
  readonly mark: (value: string) => string;
}

function labeller(
  values: readonly (string | null)[],
  mask: (value: string) => string,
): (value: string) => string {
  const raw = new Set(values.filter((v): v is string => v !== null));
  const used = new Set(raw);
  const labels = new Map<string, string>();
  const next = new Map<string, number>();
  for (const value of raw) {
    const base = mask(value);
    if (base === value) continue;
    let label = base;
    let n = next.get(base) ?? 1;
    while (used.has(label)) label = `${base} (${++n})`;
    next.set(base, n);
    used.add(label);
    labels.set(value, label);
  }
  return (value) => labels.get(value) ?? value;
}

// An account value is a cell of an account column: any number of 5 digits or more shows its last 4.
const ACCOUNT_CELL: ReadonlySet<number> = new Set([0]);

export function shownHistory(parsed: HistoryParse): ShownHistory {
  const account = labeller(
    parsed.rows.map((r) => r.account),
    (v) => maskCells([v], ACCOUNT_CELL)[0]!,
  );
  const mark = labeller(
    [
      ...parsed.rows.map((r) => r.transferMark),
      ...parsed.transfers.values.map((v) => v.value),
      ...(parsed.operationTypes?.values ?? []).map((v) => v.value),
    ],
    (v) => maskText(v),
  );
  // A file repeats its categories over thousands of rows.
  const texts = new Map<string, string>();
  const text = (value: string | null): string | null => {
    if (value === null) return null;
    let masked = texts.get(value);
    if (masked === undefined) texts.set(value, (masked = maskText(value)));
    return masked;
  };
  const relabel = (value: string | null, of: (v: string) => string) => (value === null ? null : of(value));
  return {
    account,
    mark,
    parsed: {
      ...parsed,
      rows: parsed.rows.map((r) => ({
        ...r,
        account: relabel(r.account, account),
        transferMark: relabel(r.transferMark, mark),
        category: text(r.category),
        subcategory: text(r.subcategory),
      })),
      transfers: {
        ...parsed.transfers,
        values: parsed.transfers.values.map((v) => ({ ...v, value: mark(v.value) })),
      },
      operationTypes: parsed.operationTypes
        ? {
            ...parsed.operationTypes,
            values: parsed.operationTypes.values.map((v) => ({ ...v, value: mark(v.value) })),
          }
        : null,
    },
  };
}
