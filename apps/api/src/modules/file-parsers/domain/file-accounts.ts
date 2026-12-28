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
import { isReadRow, type StatementEvent } from "./events.ts";
import { findHeaderRow } from "./format.ts";
import {
  accountLabel,
  dateColumnOf,
  detectSheetAccounts,
  inferHints,
  splitByAccountColumn,
  wideEntries,
  type AccountSlice,
  type AccountSource,
  type SheetAccounts,
} from "./multi-account.ts";
import { TableLimitError } from "./table.ts";

/** The largest row number the import's decisions and rows take (the routes' `row` bound). */
export const ROW_NUMBER_MAX = 1_000_000;

/**
 * The row number of the wide format's event of the account `account` (0-based among the `count` columns) on the file's
 * row `index` (0-based). One file row holds an amount for each account, so each gets a number of its own: the rows of
 * the apply, the duplicates and the review stay one event to one number.
 */
export const wideRow = (index: number, count: number, account: number): number => index * count + account + 1;

/** The file's row (from 1) a wide event's number stands for. */
export const wideSourceRow = (row: number, count: number): number => Math.floor((row - 1) / count) + 1;

export interface FileAccount {
  /** `a0`, `a1`…: the key rows are tagged with and decisions name. */
  readonly key: string;
  /** The name as printed, or «…1234» when it is a number (IBAN, card). */
  readonly name: string;
  readonly source: AccountSource;
  readonly currency: string | null;
  /** The currency is an assumption told by the equal card and operation amounts; absent — it is not. */
  readonly currencyDerived?: true;
  readonly period: { readonly from: string; readonly to: string } | null;
  /** The number of its first row, of a block of the new engine: what tells two nameless blocks of one period apart. */
  readonly firstRow?: number;
  /** Rows of the account; in a parse's checks — the ones read into an operation (`withReadRows`). */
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
  /**
   * IMP-15 FR 6, FR 7: the wide format's columns turned into rows, one event for each amount of each column, tagged with
   * the column's account key; null — the table is not in the wide format. The rows wait for the person's confirmation.
   */
  readonly wide: readonly StatementEvent[] | null;
  /**
   * The cell each wide event was read from, by the event's number: `index` — the file's row (0-based), `column` — the
   * account's column (0-based). The amount questions (IMP-05 FR 7) quote this cell, never the file row of the number.
   */
  readonly wideSources: ReadonlyMap<number, WideSource> | null;
}

export interface WideSource {
  readonly index: number;
  readonly column: number;
}

const NONE: ReadFileAccounts = { summary: null, byRow: new Map(), wide: null, wideSources: null };

/**
 * IMP-08@main-flows FR 6: an account's row count is that of its rows read into an operation, as a one-account file's
 * card counts them — not of every row of its slice.
 */
export function withReadRows(
  summary: FileAccounts,
  events: readonly Pick<StatementEvent, "account" | "date" | "legs">[],
): FileAccounts {
  const read = new Map<string, number>();
  for (const e of events)
    if (e.account !== undefined && isReadRow(e)) read.set(e.account, (read.get(e.account) ?? 0) + 1);
  return { ...summary, accounts: summary.accounts.map((a) => ({ ...a, rowCount: read.get(a.key) ?? 0 })) };
}

/**
 * IMP-08@main-flows FR 7, IMP-15@main-flows FR 2: an account of an account column or of blocks whose rows all settle in
 * one currency (a currency column) is in that currency — the «Рахунки» step makes it so, not in the space's currency
 * with its rows in another wallet. Rows of two currencies or of none leave the account's own (null: not known).
 */
export function withRowCurrencies(
  summary: FileAccounts,
  events: readonly Pick<StatementEvent, "account" | "currency" | "currencyOfOperation">[],
  derived: readonly string[] = [],
): FileAccounts {
  const seen = new Map<string, Set<string | null>>();
  for (const e of events)
    if (e.account !== undefined) {
      const set = seen.get(e.account) ?? new Set();
      set.add(e.currencyOfOperation ? null : e.currency);
      seen.set(e.account, set);
    }
  const one = (key: string): string | null => {
    const set = seen.get(key);
    const only = set && set.size === 1 ? [...set][0] : null;
    return only ?? null;
  };
  return {
    ...summary,
    accounts: summary.accounts.map((a) => {
      if (a.currency !== null || a.source === "wide") return a;
      const currency = one(a.key);
      return {
        ...a,
        currency,
        ...(currency && derived.includes(a.key) ? { currencyDerived: true as const } : {}),
      };
    }),
  };
}

/**
 * The accounts of the table, when it names at least one (a column naming one account lists that one; block and wide need two). `accountColumn` (1-based) is the column the recipe or the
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
  if (found.source === null || found.slices.length < 1) return NONE;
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
  const read = found.source === "wide" ? wideEvents(rows, found.slices) : null;
  return {
    summary: { source: found.source, accounts, unassigned: found.unassigned.length },
    byRow,
    wide: read?.events ?? null,
    wideSources: read?.sources ?? null,
  };
}

/**
 * The events of the wide format (FR 6, FR 7): for each account column, an event for each cell that is an amount. The
 * amount is decimal text as printed (its sign is the file's own), the currency the column's header names (else none:
 * the account the person picks decides it). More events than a row number can take is refused with the table's «rows»
 * ceiling, never cut: a silently missing column would be a missing account.
 */
function wideEvents(
  rows: readonly (readonly string[])[],
  slices: readonly AccountSlice[],
): { events: StatementEvent[]; sources: Map<number, WideSource> } {
  const header = findHeaderRow(rows, 0);
  const hints = inferHints(rows, header === null ? 0 : header + 1);
  const dateColumn = dateColumnOf(rows, header, hints);
  const count = slices.length;
  if (rows.length * count > ROW_NUMBER_MAX)
    throw new TableLimitError("rows", Math.floor(ROW_NUMBER_MAX / count));
  const out: StatementEvent[] = [];
  const sources = new Map<number, WideSource>();
  slices.forEach((slice, account) => {
    for (const e of wideEntries(rows, slice, dateColumn, hints)) {
      const row = wideRow(e.row, count, account);
      sources.set(row, { index: e.row, column: slice.column! });
      out.push({
        row,
        date: e.date,
        valueDate: null,
        currency: slice.currency,
        legs: [{ amount: e.amount, currency: slice.currency }],
        fee: null,
        balance: null,
        original: null,
        rate: null,
        description: null,
        counterparty: null,
        reference: null,
        currencyMark: null,
        flags: [
          ...(e.date === null ? (["date-unreadable"] as const) : []),
          ...(slice.currency === null ? (["currency-missing"] as const) : []),
        ],
        account: `a${account}`,
      });
    }
  });
  // The file's order: by row, then by column.
  return { events: out.sort((a, b) => a.row - b.row), sources };
}
