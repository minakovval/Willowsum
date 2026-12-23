/**
 * Several accounts in one table file (IMP-15@main-flows FR 1, FR 6, FR 8; G2 part 1: the detection layer). Pure: rows
 * in, proposals out. The file is untrusted: every scan is one pass over at most `TABLE_LIMITS` rows and columns, and no
 * value leaves as a number (amounts are decimal text, ARC money rule).
 *
 * Four ways to find the accounts of a sheet's table:
 * - `column` — a column whose values name the account; values that differ only in case and spaces are one account;
 * - `block` — each account has a block with its identifier in the block's head line;
 * - `wide` — accounts as columns: a date column and one column of amounts per account (FR 6). It only proposes the
 *   columns; nothing is created here (FR 7: the person confirms, a later part);
 * - the sheet itself: one account per sheet, except sheets of years or months with the same columns (one table) and
 *   sheets without transactions (skipped with a reason, FR 8).
 */
import { isDateHeader, namesSide } from "./analysis.ts";
import { headerCurrency, isCurrencyCell } from "./currency.ts";
import { findHeaderRow, normalizeHeaderCell, repeatsHeader } from "./format.ts";
import { ACCOUNT_HEADER_WORDS } from "./pairs.ts";
import { TABLE_LIMITS } from "./table.ts";
import {
  columnDateTest,
  dateCell,
  isShortNamedDate,
  numberCell,
  readDate,
  readNumber,
  type DateOrder,
  type DecimalSeparator,
} from "./values.ts";

export const ACCOUNT_SOURCES = ["column", "sheet", "block", "wide"] as const;
export type AccountSource = (typeof ACCOUNT_SOURCES)[number];

export const MULTI_ACCOUNT_LIMITS = {
  /** Distinct accounts of one column; more than this is a column of something else (counterparties, categories). */
  maxColumnAccounts: 50,
  /** Accounts as columns in a wide table. */
  maxWideAccounts: 50,
  /** Characters of an account's name in the result. */
  nameChars: 80,
  /** Data rows read to decide the shape of a table. */
  sampleRows: 1000,
} as const;

/** The key of an account's name (FR 1): the same account whatever the case and spaces («Готівка», «готівка »). */
export function accountKey(name: string): string {
  return name.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** The name as shown: first spelling seen, spaces collapsed and trimmed, cut to the limit. */
export function accountLabel(name: string): string {
  return name.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, MULTI_ACCOUNT_LIMITS.nameChars);
}

export interface AccountSlice {
  readonly key: string;
  readonly name: string;
  readonly source: AccountSource;
  /** Row indexes (0-based, in the sheet's rows) that belong to the account; for `wide` the rows with a value. */
  readonly rows: readonly number[];
  /** For `wide`: the column of the account's amounts. */
  readonly column: number | null;
  /** The currency its header names, if any (a code only; no conversion here). */
  readonly currency: string | null;
  /** ISO dates of the first and last dated row, or null. */
  readonly period: { readonly from: string; readonly to: string } | null;
}

export interface ReadHints {
  readonly dateOrder: DateOrder;
  readonly decimal: DecimalSeparator;
}

type Rows = readonly (readonly string[])[];

const cellAt = (row: readonly string[], i: number): string => (row[i] ?? "").trim();

// ——— Reading hints ———

/** The date order and the decimal separator the sample of the table shows (day-first and «,» when it does not say). */
export function inferHints(rows: Rows, from: number): ReadHints {
  let ymd = 0;
  let mdy = 0;
  let dmy = 0;
  let comma = 0;
  let dot = 0;
  for (const row of rows.slice(from, from + MULTI_ACCOUNT_LIMITS.sampleRows)) {
    for (const cell of row) {
      const d = dateCell(cell);
      // «5 May 10» may be text: a named two-digit year tells nothing of the order anyway.
      if (d && !isShortNamedDate(d)) {
        const [a, b] = d.parts;
        if (a.length === 4) ymd++;
        else if (Number(a) > 12) dmy++;
        else if (Number(b) > 12) mdy++;
        continue;
      }
      if (/^[-−(]?\d[\d\s.,']*[.,]\d{2}\)?$/.test(cell.trim())) {
        if (/[.,]\d{2}\)?$/.test(cell) && cell.trim().at(-3) === ",") comma++;
        else dot++;
      }
    }
  }
  const dateOrder: DateOrder = ymd > Math.max(mdy, dmy) ? "ymd" : mdy > dmy ? "mdy" : "dmy";
  return { dateOrder, decimal: dot > comma ? "." : "," };
}

/** `short`: also read a month name with a two-digit year — only in a column of dates (`shortDateColumns`). */
function isoOf(cell: string, hints: ReadHints, short = false): string | null {
  const d = dateCell(cell);
  return d && (short || !isShortNamedDate(d)) ? readDate(d, hints.dateOrder) : null;
}

/** The columns (from 0) that are dates by their header, or by their cells in the rows with a number (`columnDateTest`). */
function shortDateColumns(rows: Rows, header: readonly string[] = []): ReadonlySet<number> {
  const operations = rows
    .slice(0, MULTI_ACCOUNT_LIMITS.sampleRows)
    .filter((r) => r.some((c) => numberCell(c.trim()) !== null));
  const width = Math.min(TABLE_LIMITS.maxColumns, Math.max(0, ...operations.map((r) => r.length)));
  const out = new Set<number>();
  for (let c = 0; c < width; c++) {
    const cells = operations.map((r) => cellAt(r, c));
    const isDate = columnDateTest(cells, { dateHeader: isDateHeader(cellAt(header, c)) });
    if (cells.every((t) => dateCell(t) === null || isDate(t))) out.add(c);
  }
  return out;
}

/** The decimal text of an amount cell (FR 6 «value normalization»): «-1 234,50» → «-1234.50»; null — not a number. */
export function normalizeAmount(cell: string, hints: ReadHints): string | null {
  const n = numberCell(cell);
  if (!n) return null;
  const value = readNumber(n, hints.decimal)?.value ?? null;
  // «(0,00)» is zero, not «-0.00»: part 2 compares and sums these strings.
  if (value !== null && !/[1-9]/.test(value)) return "0.00";
  return value;
}

function periodOf(
  rows: Rows,
  indexes: readonly number[],
  dateColumn: number | null,
  hints: ReadHints,
): AccountSlice["period"] {
  if (dateColumn === null) return null;
  let from: string | null = null;
  let to: string | null = null;
  for (const i of indexes) {
    const iso = isoOf(cellAt(rows[i] ?? [], dateColumn), hints, true);
    if (iso === null) continue;
    if (from === null || iso < from) from = iso;
    if (to === null || iso > to) to = iso;
  }
  return from !== null && to !== null ? { from, to } : null;
}

/** The column most of whose data cells are dates, or null (at least half of the non-empty cells). */
export function dateColumnOf(rows: Rows, headerRow: number | null, hints: ReadHints): number | null {
  const start = headerRow === null ? 0 : headerRow + 1;
  const header = headerRow === null ? null : (rows[headerRow] ?? []);
  const data = rows
    .slice(start, start + MULTI_ACCOUNT_LIMITS.sampleRows)
    .filter((r) => header === null || !repeatsHeader(r, header));
  const width = Math.min(TABLE_LIMITS.maxColumns, Math.max(0, ...data.map((r) => r.length)));
  let best: number | null = null;
  let bestShare = 0;
  const short = shortDateColumns(data, header ?? []);
  for (let c = 0; c < width; c++) {
    let dates = 0;
    let filled = 0;
    for (const r of data) {
      const t = cellAt(r, c);
      if (t === "") continue;
      filled++;
      if (isoOf(t, hints, short.has(c)) !== null) dates++;
    }
    const share = filled === 0 ? 0 : dates / filled;
    if (filled >= 2 && share >= 0.5 && share > bestShare) [best, bestShare] = [c, share];
  }
  return best;
}

// ——— Account column (FR 1) ———

export interface AccountColumn {
  readonly column: number;
  readonly header: string;
  /** 0–1: how sure the engine is (header word and shape of the values). */
  readonly score: number;
}

/**
 * The column that names the account of a row (FR 1: by header and values). A header with an account word and a column
 * of few repeated text values qualifies; a column of dates, numbers or many distinct values never does.
 */
export function findAccountColumn(
  rows: Rows,
  headerRow: number | null,
  hints: ReadHints,
): AccountColumn | null {
  if (headerRow === null) return null;
  const header = rows[headerRow] ?? [];
  const data = rows
    .slice(headerRow + 1, headerRow + 1 + MULTI_ACCOUNT_LIMITS.sampleRows)
    .filter((r) => !repeatsHeader(r, header));
  let best: AccountColumn | null = null;
  const short = shortDateColumns(data, header);
  for (let c = 0; c < Math.min(header.length, TABLE_LIMITS.maxColumns); c++) {
    const h = cellAt(header, c);
    const words = normalizeHeaderCell(h).split(" ");
    if (!words.some((w) => ACCOUNT_HEADER_WORDS.has(w))) continue;
    const keys = new Map<string, number>();
    let filled = 0;
    let textual = 0;
    for (const r of data) {
      const t = cellAt(r, c);
      if (t === "") continue;
      filled++;
      if (isoOf(t, hints, short.has(c)) === null && numberCell(t) === null) textual++;
      keys.set(accountKey(t), (keys.get(accountKey(t)) ?? 0) + 1);
    }
    if (filled < 2 || textual * 10 < filled * 9) continue;
    // A column of currency codes («Валюта картки») is a currency, never an account, whatever its header says.
    if (data.every((r) => cellAt(r, c) === "" || isCurrencyCell(cellAt(r, c)))) continue;
    if (keys.size > MULTI_ACCOUNT_LIMITS.maxColumnAccounts || keys.size * 2 > filled) continue;
    const score = Math.round((0.6 + 0.4 * (1 - keys.size / filled)) * 100) / 100;
    if (best === null || score > best.score) best = { column: c, header: h, score };
  }
  return best;
}

/**
 * Splits the data rows by the account column. Values that differ only in case and spaces are one account (the first
 * spelling names it); a row without a value is returned apart in `unassigned` (it is never put into an account).
 */
export function splitByAccountColumn(
  rows: Rows,
  headerRow: number,
  column: number,
  hints: ReadHints,
): { readonly slices: AccountSlice[]; readonly unassigned: number[] } {
  const dateColumn = dateColumnOf(rows, headerRow, hints);
  const groups = new Map<string, { name: string; rows: number[] }>();
  const unassigned: number[] = [];
  for (let i = headerRow + 1; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.every((c) => c.trim() === "") || repeatsHeader(row, rows[headerRow]!)) continue;
    const t = cellAt(row, column);
    if (t === "") {
      unassigned.push(i);
      continue;
    }
    const key = accountKey(t);
    const g = groups.get(key) ?? { name: accountLabel(t), rows: [] };
    g.rows.push(i);
    groups.set(key, g);
  }
  const slices = [...groups].map(([key, g]): AccountSlice => ({
    key,
    name: g.name,
    source: "column",
    rows: g.rows,
    column: null,
    currency: null,
    period: periodOf(rows, g.rows, dateColumn, hints),
  }));
  return { slices, unassigned };
}

// ——— Blocks (FR 1) ———

const IBAN = /(?<![A-Z0-9])[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}(?![A-Z0-9])/;
// One separator between runs of mask characters: no nested quantifier, so a long run without digits fails in linear time.
const MASK = /[*xX•]+(?:[ -][*xX•]+)*[ -]?\d{4}(?!\d)/;
/** A block's head line is short (a label and an identifier); a longer line is never read as one. */
const MAX_HEAD_CHARS = 200;
const BLOCK_LABEL = /^(?:рахунок|картка|карта|account|card|iban|cuenta|konto|compte|conto)\b[\s:№#-]*(.*)$/iu;

/** The identifier a block's head line carries: an IBAN, a masked card or the text after «Рахунок:». */
function blockHead(row: readonly string[]): { key: string; name: string } | null {
  const cells = row.map((c) => c.trim()).filter((c) => c !== "");
  if (cells.length === 0 || cells.length > 2) return null;
  const text = cells.join(" ");
  if (text.length > MAX_HEAD_CHARS) return null;
  const upper = text.normalize("NFKC").toUpperCase();
  const iban = IBAN.exec(upper)?.[0];
  if (iban) return { key: iban.replace(/ /g, ""), name: iban.replace(/ /g, "") };
  const mask = MASK.exec(text)?.[0];
  if (mask) return { key: accountKey(mask.replace(/[\s-]/g, "")), name: accountLabel(mask) };
  const label = BLOCK_LABEL.exec(text);
  if (
    label &&
    label[1]!.trim() !== "" &&
    cells.some((c) => c.endsWith(":") || /:\s*\S/.test(c) || cells.length === 2)
  )
    return { key: accountKey(label[1]!), name: accountLabel(label[1]!) };
  return null;
}

/** A line of words only: the header row of a block's table (at least two cells, none a value). */
const isHeaderLine = (row: readonly string[], hints: ReadHints): boolean => {
  const cells = row.map((c) => c.trim()).filter((c) => c !== "");
  return (
    cells.length >= 2 &&
    cells.every((c) => isoOf(c, hints) === null && numberCell(c) === null && /\p{L}/u.test(c))
  );
};

/**
 * Blocks of one account each: a head line with the identifier, a header line, then the rows to the next head (FR 1).
 * Fewer than two heads is not a block layout (null). The same identifier in two blocks is one account.
 */
export function detectBlocks(rows: Rows, hints: ReadHints): AccountSlice[] | null {
  const heads: { at: number; key: string; name: string }[] = [];
  for (let i = 0; i < Math.min(rows.length, TABLE_LIMITS.maxLines); i++) {
    const head = blockHead(rows[i]!);
    if (head === null) continue;
    let next = i + 1;
    while (next < rows.length && rows[next]!.every((c) => c.trim() === "")) next++;
    if (next < rows.length && isHeaderLine(rows[next]!, hints)) heads.push({ at: i, ...head });
  }
  if (heads.length < 2) return null;
  const groups = new Map<string, { name: string; rows: number[] }>();
  heads.forEach((h, n) => {
    const end = heads[n + 1]?.at ?? rows.length;
    const g = groups.get(h.key) ?? { name: h.name, rows: [] };
    for (let i = h.at + 1; i < end; i++) {
      const row = rows[i]!;
      if (row.every((c) => c.trim() === "") || isHeaderLine(row, hints)) continue;
      g.rows.push(i);
    }
    groups.set(h.key, g);
  });
  return [...groups].map(([key, g]) => ({
    key,
    name: g.name,
    source: "block" as const,
    rows: g.rows,
    column: null,
    currency: null,
    period: periodOf(rows, g.rows, dateColumnOf(rows, heads[0]!.at + 1, hints), hints),
  }));
}

// ——— Wide format: accounts as columns (FR 6) ———

/** Headers of columns that are numbers but never an account: running balance, totals, the rate. */
const NOT_ACCOUNT_WORDS = new Set([
  "залишок",
  "баланс",
  "разом",
  "всього",
  "підсумок",
  "підсумки",
  "итого",
  "total",
  "totals",
  "balance",
  "sum",
  "курс",
  "rate",
  "комісія",
  "fee",
]);

/**
 * The accounts of a table in the wide format (FR 6): a date column, a header row, and two or more columns of amounts,
 * each an account named by its header. Returns null when the table has one amount column (an ordinary statement) or no
 * date column. The proposal creates nothing: the columns are shown for confirmation (FR 7, a later part).
 */
export function detectWide(rows: Rows, headerRow: number | null, hints: ReadHints): AccountSlice[] | null {
  if (headerRow === null) return null;
  const dateColumn = dateColumnOf(rows, headerRow, hints);
  if (dateColumn === null) return null;
  const header = rows[headerRow] ?? [];
  const data = rows
    .map((r, i) => ({ r, i }))
    .filter(({ r, i }) => i > headerRow && !repeatsHeader(r, header));
  const slices: AccountSlice[] = [];
  for (let c = 0; c < Math.min(header.length, TABLE_LIMITS.maxColumns); c++) {
    const name = cellAt(header, c);
    if (c === dateColumn || name === "") continue;
    if (
      normalizeHeaderCell(name)
        .split(" ")
        .some((w) => NOT_ACCOUNT_WORDS.has(w))
    )
      continue;
    const withValue: number[] = [];
    let filled = 0;
    let numbers = 0;
    data.forEach(({ r, i }) => {
      const t = cellAt(r, c);
      if (t === "") return;
      filled++;
      if (normalizeAmount(t, hints) !== null) {
        numbers++;
        withValue.push(i);
      }
    });
    if (filled === 0 || numbers * 10 < filled * 9) continue; // a column of text is not an account
    slices.push({
      key: accountKey(name),
      name: accountLabel(name),
      source: "wide",
      rows: withValue,
      column: c,
      currency: headerCurrency(name),
      period: periodOf(rows, withValue, dateColumn, hints),
    });
  }
  if (slices.length < 2 || slices.length > MULTI_ACCOUNT_LIMITS.maxWideAccounts) return null;
  // A single account's debit and credit columns are not two accounts: the engine has a reading for those already.
  const DIRECTION = new Set([
    "дебет",
    "кредит",
    "debit",
    "credit",
    "витрати",
    "надходження",
    "income",
    "expense",
  ]);
  if (slices.every((s) => DIRECTION.has(normalizeHeaderCell(s.name).split(" ")[0] ?? ""))) return null;
  // IMP-06@main-flows FR 1: nor are a pair of outflows and inflows named so («Paid out», «Paid in»). A pair known only
  // by its cells is the engine's when a balance chain proves it (`parse-statement.ts`); else the columns stay accounts.
  const directed = (role: "debit" | "credit") => slices.some((s) => namesSide(s.name, role));
  if (slices.length === 2 && directed("debit") && directed("credit")) return null;
  return slices;
}

/** One normalised row of an account in the wide format: the date and the amount as decimal text. */
export interface WideEntry {
  readonly row: number;
  readonly date: string | null;
  readonly amount: string;
}

/** The entries of a wide column (FR 6 «value normalization»); a cell that is no number is left out. */
export function wideEntries(
  rows: Rows,
  slice: AccountSlice,
  dateColumn: number | null,
  hints: ReadHints,
): WideEntry[] {
  if (slice.column === null) return [];
  const out: WideEntry[] = [];
  for (const i of slice.rows) {
    const amount = normalizeAmount(cellAt(rows[i] ?? [], slice.column), hints);
    if (amount === null) continue;
    out.push({
      row: i,
      date: dateColumn === null ? null : isoOf(cellAt(rows[i] ?? [], dateColumn), hints, true),
      amount,
    });
  }
  return out;
}

// ——— Sheets (FR 1, FR 8) ———

export interface SheetInput {
  readonly name: string;
  readonly rows: Rows;
}

export type SheetSkipReason = "no-transactions";

export interface SheetPlan {
  /** Sheets read as one table, in the order of the workbook (the first is the table's head). */
  readonly tables: readonly { readonly sheets: readonly string[] }[];
  /** FR 8: sheets without a transaction, with the reason shown on the file's card (sheets read as one table are in `tables`). */
  readonly skipped: readonly { readonly sheet: string; readonly reason: SheetSkipReason }[];
}

const PERIOD_NAME =
  /^(?:(?:19|20)\d{2}(?:[-./ ](?:0?[1-9]|1[0-2]))?|(?:0?[1-9]|1[0-2])[-./ ](?:19|20)\d{2}|q[1-4][ -]?(?:19|20)\d{2}|(?:19|20)\d{2}[ -]?q[1-4]|(?:19|20)\d{2})$/iu;
const MONTH_ONLY = new Set(
  (
    "січень лютий березень квітень травень червень липень серпень вересень жовтень листопад грудень " +
    "january february march april may june july august september october november december " +
    "jan feb mar apr jun jul aug sep sept oct nov dec"
  ).split(" "),
);

/** A sheet named for a year or a month («2024», «03.2024», «Q1 2024», «Березень»): a part of a table in time. */
export function isPeriodName(name: string): boolean {
  const t = name.trim().normalize("NFKC").toLowerCase();
  const word = t.replace(/[\d\s./-]+/g, " ").trim();
  return PERIOD_NAME.test(t) || MONTH_ONLY.has(word);
}

const headerSignature = (rows: Rows): string | null => {
  const at = findHeaderRow(rows, 0);
  return at === null ? null : rows[at]!.map((c) => normalizeHeaderCell(c)).join("|");
};

/** Whether the sheet holds at least one transaction: a row with a date and a number (FR 8). */
export function hasTransactions(rows: Rows, hints: ReadHints): boolean {
  const head = findHeaderRow(rows, 0);
  const short = shortDateColumns(rows, head === null ? [] : rows[head]);
  for (const row of rows.slice(0, TABLE_LIMITS.maxLines)) {
    let date = false;
    let number = false;
    for (const [i, c] of row.entries()) {
      const t = c.trim();
      if (t === "") continue;
      if (isoOf(t, hints, short.has(i)) !== null) date = true;
      else if (numberCell(t) !== null) number = true;
    }
    if (date && number) return true;
  }
  return false;
}

/**
 * Which sheets are accounts (FR 1, FR 8). Sheets without a transaction are skipped. Sheets named for years or months
 * with the same columns are one table. Any other sheet is a table of its own account; the caller reads each one.
 */
export function planSheets(sheets: readonly SheetInput[]): SheetPlan {
  return planFromSummaries(sheets.map(summarizeSheet));
}

/** What the plan needs of a sheet: whether it holds a transaction and its header; the rows may be let go after it. */
export interface SheetSummary {
  readonly name: string;
  readonly live: boolean;
  readonly signature: string | null;
}

export function summarizeSheet(s: SheetInput): SheetSummary {
  const live = hasTransactions(s.rows, inferHints(s.rows, 0));
  return { name: s.name, live, signature: live ? headerSignature(s.rows) : null };
}

export function planFromSummaries(sheets: readonly SheetSummary[]): SheetPlan {
  const skipped: { sheet: string; reason: SheetSkipReason }[] = [];
  const tables: { sheets: string[] }[] = [];
  const bySignature = new Map<string, { sheets: string[] }>();
  for (const s of sheets) {
    if (!s.live) {
      skipped.push({ sheet: s.name, reason: "no-transactions" });
      continue;
    }
    const period = s.signature !== null && isPeriodName(s.name);
    const head = period ? bySignature.get(s.signature!) : undefined;
    if (head) {
      head.sheets.push(s.name);
      continue;
    }
    const table = { sheets: [s.name] };
    tables.push(table);
    if (period && !bySignature.has(s.signature!)) bySignature.set(s.signature!, table);
  }
  return { tables, skipped };
}

// ——— One sheet, all ways ———

export interface SheetAccounts {
  /** `null` — the sheet is one account's table (no way found several). */
  readonly source: AccountSource | null;
  readonly slices: readonly AccountSlice[];
  /** Rows of the account column with no value: never put into an account (FR 7: the person decides). */
  readonly unassigned: readonly number[];
  readonly accountColumn: AccountColumn | null;
}

/** The accounts of one sheet's rows: an account column first, then blocks, then the wide format (FR 1, FR 6). */
export function detectSheetAccounts(rows: Rows, hints?: ReadHints): SheetAccounts {
  const header = findHeaderRow(rows, 0);
  const h = hints ?? inferHints(rows, header === null ? 0 : header + 1);
  const column = findAccountColumn(rows, header, h);
  if (column !== null && header !== null) {
    const { slices, unassigned } = splitByAccountColumn(rows, header, column.column, h);
    if (slices.length >= 1) return { source: "column", slices, unassigned, accountColumn: column };
  }
  const blocks = detectBlocks(rows, h);
  if (blocks !== null) return { source: "block", slices: blocks, unassigned: [], accountColumn: null };
  const wide = detectWide(rows, header, h);
  if (wide !== null) return { source: "wide", slices: wide, unassigned: [], accountColumn: null };
  return { source: null, slices: [], unassigned: [], accountColumn: null };
}
