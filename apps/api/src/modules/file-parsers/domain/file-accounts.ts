/**
 * The accounts of one statement file as the parse reports them (IMP-15@main-flows FR 1, FR 2; G2 part 2): the detection
 * of `multi-account.ts` turned into a short summary for the «Рахунки» step and a tag for each row. Pure.
 *
 * A file with one account has no summary (`null`): it goes the way it always did. With several, each row of the table
 * carries the key of its account (`StatementEvent.account`), `a0`, `a1`… in the order of first appearance — never the
 * file's own text, so the key is safe to keep and to put in a decision's slot. The summary keeps the account's name as
 * the file prints it (cut), except a name that is an IBAN or a card number: that is kept as «…» and 4 characters, like
 * every other number of an account in the checks.
 */
import { findHeaderRow } from "./format.ts";
import {
  accountLabel,
  detectSheetAccounts,
  inferHints,
  splitByAccountColumn,
  type AccountSource,
  type SheetAccounts,
} from "./multi-account.ts";

export interface FileAccount {
  /** `a0`, `a1`…: the key rows are tagged with and decisions name. */
  readonly key: string;
  /** The name as printed, or «…1234» when it is a number (IBAN, card). */
  readonly name: string;
  readonly source: AccountSource;
  readonly currency: string | null;
  readonly period: { readonly from: string; readonly to: string } | null;
  /** Rows of the table that belong to the account (for the wide format: rows with a value). */
  readonly rowCount: number;
}

export interface FileAccounts {
  /** How the accounts were found (all of one file share it). */
  readonly source: AccountSource;
  readonly accounts: readonly FileAccount[];
  /** Rows of the account column with no value: in no account, never imported (FR 3: the person decides later). */
  readonly unassigned: number;
}

/** A number is never kept whole: an IBAN, or a run of 8 or more digits (a card, an account number). */
const NUMBER_LIKE = /[A-Z]{2}\d{2}[A-Z0-9 ]{10,}|\d(?:[ -]?\d){7,}/i;

/** The name of an account as the summary keeps it: cut, and masked to «…» and its last 4 characters if it is a number. */
export function accountDisplayName(name: string): string {
  const label = accountLabel(name);
  return NUMBER_LIKE.test(label) ? `…${[...label.replace(/[^\p{L}\p{N}]/gu, "")].slice(-4).join("")}` : label;
}

export interface ReadFileAccounts {
  readonly summary: FileAccounts | null;
  /** The account key of each tagged row, by the row's index in the file (0-based). */
  readonly byRow: ReadonlyMap<number, string>;
}

const NONE: ReadFileAccounts = { summary: null, byRow: new Map() };

/**
 * The accounts of the table, when it holds two or more. `accountColumn` (1-based) is the column the recipe or the
 * person gave the role «рахунок» (IMP-06@main-flows FR 1); without it the engine looks (FR 1: header and values).
 */
export function readFileAccounts(
  rows: readonly (readonly string[])[],
  headerRow: number | null,
  accountColumn?: number,
  /**
   * The engine already reads the table as one statement (a column named «Сума», «Дебет», «Залишок»…): its amount columns are
   * the statement's own, not accounts, so the wide format is not proposed (a card statement with fee and cashback columns).
   */
  readsAsStatement = false,
): ReadFileAccounts {
  let found: SheetAccounts;
  if (accountColumn !== undefined) {
    const header = headerRow ?? findHeaderRow(rows, 0);
    if (header === null) return NONE;
    const hints = inferHints(rows, header + 1);
    const split = splitByAccountColumn(rows, header, accountColumn - 1, hints);
    found = { source: "column", slices: split.slices, unassigned: split.unassigned, accountColumn: null };
  } else {
    found = detectSheetAccounts(rows);
  }
  if (found.source === null || found.slices.length < 2) return NONE;
  if (found.source === "wide" && readsAsStatement) return NONE;
  const byRow = new Map<number, string>();
  const accounts = found.slices.map((s, i): FileAccount => {
    const key = `a${i}`;
    // The wide format reads no row into an account: one row holds an amount for each (FR 7: the person confirms first).
    if (s.source !== "wide") for (const r of s.rows) byRow.set(r, key);
    return {
      key,
      name: accountDisplayName(s.name),
      source: s.source,
      currency: s.currency,
      period: s.period,
      rowCount: s.rows.length,
    };
  });
  return { summary: { source: found.source, accounts, unassigned: found.unassigned.length }, byRow };
}
