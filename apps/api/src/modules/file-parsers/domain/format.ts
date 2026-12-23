import { isCurrencyCode } from "@willowsum/domain-kernel";
import { holdsFigureLabel } from "./figure-labels.ts";
import { dateCell, numberCell } from "./values.ts";

/**
 * The format's signature (IMP-06@PoC FR 7): the normalised header, the number of columns and the labels of the
 * preamble (the lines before the table). Case, diacritics, digits and currency codes in a header are ignored —
 * «Залишок (EUR)» and «Залишок (UAH)» are one format. Of the preamble only a label's key counts — the text before «:»
 * of a line's first cell, without digits and month names, and never one with «@». A line without «:» (a title, a
 * client's name beside an account number, an e-mail) gives no label, and values after «:» never count, so account
 * numbers, periods, names and e-mails stay out of the signature. The fingerprint is the hash of
 * `signatureText` (application layer); `signatureSimilarity` hints «формат змінився».
 */
export interface FormatSignature {
  readonly version: 1;
  /** Columns of the header row (up to its last non-empty cell). */
  readonly columns: number;
  /** The normalised header cells. */
  readonly header: readonly string[];
  /** The normalised labels of the preamble, unique, sorted. */
  readonly labels: readonly string[];
}

/** Rows searched for the header after the skipped ones. */
const HEADER_SEARCH_ROWS = 50;
/** Rows whose widths give the table's usual width. */
const WIDTH_SAMPLE_ROWS = 200;
/** Differently written second headers whose tables are compared: each costs two windows of rows, so they are bounded. */
const SECOND_HEADERS_CHECKED = 50;
/** Currency words a header writes that are not ISO codes. */
const CURRENCY_WORDS = new Set(["грн", "руб", "zł", "zl", "kr"]);

/** Month names (Ukrainian nominative and genitive, English), normalised: a label drops them (FR 7, periods). */
const MONTHS = new Set(
  [
    "січень січня лютий лютого березень березня квітень квітня травень травня червень червня",
    "липень липня серпень серпня вересень вересня жовтень жовтня листопад листопада грудень грудня",
    "january february march april may june july august september october november december",
    "jan feb mar apr jun jul aug sep sept oct nov dec",
  ]
    .join(" ")
    .split(" ")
    .map((m) => normalizeHeaderCell(m)),
);

/** A header cell (or a label) as the signature compares it. */
export function normalizeHeaderCell(cell: string): string {
  return cell
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .split(/[^\p{L}]+/u)
    .filter((token) => token && !(/^[A-Za-z]{3}$/.test(token) && isCurrencyCode(token.toUpperCase())))
    .map((token) => token.toLowerCase())
    .filter((token) => !CURRENCY_WORDS.has(token))
    .join(" ");
}

const VALUE = /^[-+]?[\d\s.,'’]+$|^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}|^[A-Z]{2}\d{2}[A-Z0-9 ]{10,}$/i;

const width = (row: readonly string[]): number => {
  let w = row.length;
  while (w > 0 && row[w - 1]!.trim() === "") w--;
  return w;
};

const filled = (row: readonly string[]): string[] => row.map((c) => c.trim()).filter((c) => c !== "");

/** A wide row of words and no values: what a header looks like, whatever its «:». */
const wordy = (cells: readonly string[], needed: number): boolean =>
  cells.length >= needed &&
  !cells.some((c) => VALUE.test(c)) &&
  cells.filter((c) => /\p{L}/u.test(c)).length * 3 >= cells.length * 2;

/** A row as wide as the table, with a date and an amount: an operation, or a dated figure of the preamble. */
const isDated = (cells: readonly string[], needed: number): boolean =>
  cells.length >= needed &&
  cells.some((c) => dateCell(c) !== null) &&
  cells.some((c) => dateCell(c) === null && numberCell(c) !== null);

const isCode = (cell: string): boolean => isCurrencyCode(cell.toUpperCase());

/** Free text of an operation (a description, a payee): words that are no date, number or currency code. */
const isText = (cell: string): boolean =>
  /\p{L}/u.test(cell) && dateCell(cell) === null && numberCell(cell) === null && !isCode(cell);

/** Any value but a date: a text, an amount, a currency, a sign. */
const isValue = (cell: string): boolean => cell !== "" && dateCell(cell) === null;

const isDate = (cell: string): boolean => dateCell(cell) !== null;

/** A title as two tables compare it: unlike the signature's, with its currency and digits («Amount (USD)»). */
const titleOf = (cell: string): string =>
  cell
    .normalize("NFKC")
    .replace(/[\s:]+/g, " ")
    .trim()
    .toLowerCase();

/**
 * A row under the header that only repeats its titles: no date or number, at least two filled cells, and every filled
 * cell says the title of its own column. One other title («Amount (USD)» under «Amount (EUR)», «Credit» under «Debit»)
 * makes it another table's header: the rows below it are not the first header's, so it is not taken here. A repeated
 * header stays a row of the table, read as no operation, but its words are no values of a column: every fact about what
 * a column holds is told without it (IMP-01@PoC FR 5).
 */
export function repeatsHeader(row: readonly string[], header: readonly string[]): boolean {
  let same = 0;
  for (let c = 0; c < row.length; c++) {
    const cell = row[c]!.trim();
    if (cell === "") continue;
    if (dateCell(cell) !== null || numberCell(cell) !== null) return false;
    if (titleOf(cell) !== titleOf(header[c] ?? "")) return false;
    same += 1;
  }
  return same >= 2;
}

/** The columns with such a cell in the rows under a header. */
const columnsOf = (
  header: readonly string[],
  under: readonly (readonly string[])[],
  is: (cell: string) => boolean,
): number[] => header.map((_, c) => c).filter((c) => under.some((row) => is((row[c] ?? "").trim())));

/**
 * Whether two header rows head tables of the same kind: at least two titles in common, one of them over free text in the
 * first table, and every column of the second but a date stands under the same title, currency included, in the same
 * place in the first; two date columns do not change places. A summary of the preamble («From:;To:;Currency;Balance», «Description;Date;Balance:»), however
 * many rows of values it has, lacks the table's description, amounts or currency, or has them in another order: read
 * under its titles, a balance would become the amount and an operation in USD one in EUR.
 */
const sameKind = (
  a: readonly string[],
  underA: readonly (readonly string[])[],
  b: readonly string[],
  underB: readonly (readonly string[])[],
): boolean => {
  const [first, second] = [a.map(titleOf), b.map(titleOf)];
  const shared = new Set(second.filter((t) => t !== "" && first.includes(t)));
  // «Value date;Date» under «Date;Value date»: the value date would become the operation's date. A date column that only
  // moved, with no dates left in its old place, is no swap: its rows are shown as unread.
  const dates = columnsOf(b, underB, isDate);
  const swapped = dates.some((c) => second[c] !== first[c] && dates.includes(first.indexOf(second[c]!)));
  return (
    !swapped &&
    shared.size >= 2 &&
    columnsOf(a, underA, isText).some((c) => shared.has(first[c]!)) &&
    columnsOf(b, underB, isValue).every((c) => second[c] !== "" && second[c] === first[c]) &&
    // A currency the first names and the second does not would become the second's.
    columnsOf(a, underA, isCode).every((c) => second[c] === first[c])
  );
};

/** The fewest filled cells of a header or a row of the table: 60 % of the table's usual width. */
function neededWidth(rows: readonly (readonly string[])[], from: number): number {
  const widths = new Map<number, number>();
  for (const row of rows.slice(from, from + WIDTH_SAMPLE_ROWS)) {
    const w = filled(row).length;
    if (w >= 2) widths.set(w, (widths.get(w) ?? 0) + 1);
  }
  let usual = 2;
  let seen = 0;
  for (const [w, n] of widths) if (n > seen || (n === seen && w > usual)) [usual, seen] = [w, n];
  return Math.max(2, Math.ceil(usual * 0.6));
}

/**
 * The header without «:» below a header with one, where the search of `findHeaderRow` ends (0-based); null — none, or
 * the row found has fewer than two titles of the header (`sameKind` asks for them): a note of the only table.
 */
function secondHeaderRow(
  rows: readonly (readonly string[])[],
  from: number,
  headerRow: number | null,
): number | null {
  if (headerRow === null || !filled(rows[headerRow] ?? []).some((c) => c.endsWith(":"))) return null;
  const needed = neededWidth(rows, from);
  const titles = new Set(filled(rows[headerRow]!).map(titleOf));
  for (let i = headerRow + 1; i < Math.min(rows.length, from + HEADER_SEARCH_ROWS); i++) {
    const cells = filled(rows[i]!);
    if (wordy(cells, needed) && !cells.some((c) => c.endsWith(":")))
      return new Set(cells.map(titleOf).filter((t) => titles.has(t))).size >= 2 ? i : null;
  }
  return null;
}

/**
 * The lines with a figure's label or word (`figure-labels.ts`: balances, totals, turnovers, counts, periods) between a header with «:»
 * and the header without one below it (0-based). Without the «:» rule of `findHeaderRow` they are preamble, so they stay
 * no operations when the block above the lower header is read as the table (IMP-01@PoC FR 5). None with no header below.
 */
export function preambleFigures(
  rows: readonly (readonly string[])[],
  from: number,
  headerRow: number | null,
): ReadonlySet<number> {
  const found = new Set<number>();
  const second = secondHeaderRow(rows, from, headerRow);
  if (headerRow === null || second === null) return found;
  for (let i = headerRow + 1; i < second; i++) if (holdsFigureLabel(rows[i]!)) found.add(i);
  return found;
}

/**
 * The lines that tell about the file, not its operations: the rows above the header and, when a header with «:» stands
 * above a second one, the lines between the two that are no dated rows. They hold the account, the bank and the
 * currency of the second table: without them a foreign account is not noticed. A line of `figures` (`preambleFigures`)
 * is no operation, so it is one of them with a date too.
 */
export function preambleRows(
  rows: readonly (readonly string[])[],
  from: number,
  headerRow: number | null,
  figures: ReadonlySet<number> = new Set(),
): readonly (readonly string[])[] {
  if (headerRow === null) return [];
  const above = rows.slice(from, headerRow);
  const second = secondHeaderRow(rows, from, headerRow);
  if (second === null) return above;
  const needed = neededWidth(rows, from);
  const between = rows
    .slice(headerRow + 1, second)
    .filter((row, i) => figures.has(headerRow + 1 + i) || !isDated(filled(row), needed));
  return [...above, ...between];
}

/**
 * Every row above the second header, the first table's own included; null — no second header. The currency codes among
 * them tell whether «1,500» of the second table is a whole number (`zeroDecimalSource`), whichever header is chosen.
 */
export function rowsAboveSecondHeader(
  rows: readonly (readonly string[])[],
  from: number,
  headerRow: number | null,
): readonly (readonly string[])[] | null {
  const second = secondHeaderRow(rows, from, headerRow);
  return second === null ? null : rows.slice(from, second);
}

const datedRows = (
  rows: readonly (readonly string[])[],
  start: number,
  end: number,
  needed: number,
): (readonly string[])[] => rows.slice(start, end).filter((row) => isDated(filled(row), needed));

/**
 * Whether the header rows `first` and `second` (below it) head tables of the same kind (`sameKind`), judged by the rows
 * under each — at most `WIDTH_SAMPLE_ROWS`: dated rows stand under the first (two when its first cell is a «key:»).
 */
function headsSameTable(
  rows: readonly (readonly string[])[],
  first: number,
  second: number,
  needed: number,
): boolean {
  // A figure line is no operation: a block of nothing else is the preamble's, whatever its titles.
  const own = datedRows(rows, first + 1, Math.min(second, first + 1 + WIDTH_SAMPLE_ROWS), needed).filter(
    (row) => !holdsFigureLabel(row),
  );
  if (own.length < (filled(rows[first]!)[0]!.endsWith(":") ? 2 : 1)) return false;
  const end = second + 1 + WIDTH_SAMPLE_ROWS;
  const dated = datedRows(rows, second + 1, end, needed);
  // Dates `isDated` does not know («20261114», «14.11.»): the columns are told from every row as wide as the table.
  const below = dated.length
    ? dated
    : rows.slice(second + 1, end).filter((row) => filled(row).length >= needed);
  return sameKind(rows[first]!, own, rows[second]!, below);
}

/** A title without its closing «:» and spaces. A loop, not `/[\s:]+$/`: that is quadratic in a title's inner spaces. */
function withoutColon(title: string): string {
  let end = title.length;
  while (end > 0 && /[\s:]/.test(title[end - 1]!)) end--;
  return title.slice(0, end);
}

/**
 * The rows with each second header of the table's own kind written in the header's titles: a row under the header
 * (`headerRow`, whoever chose it) that names the same columns otherwise (a «Date» under «Value on») and heads the same
 * table (`headsSameTable`), and each later row with its titles. Its words are then no values of a column
 * (`repeatsHeader`), or a sign or a type column would be told from them (IMP-01@PoC FR 5, #2293). A title loses its
 * closing «:», so the row never becomes a «key:» line. The same array when there is no such row.
 */
export function alignSecondHeaders(
  rows: readonly (readonly string[])[],
  from: number,
  headerRow: number | null,
): readonly (readonly string[])[] {
  const header = headerRow === null ? undefined : rows[headerRow];
  if (headerRow === null || header === undefined) return rows;
  const titles = new Set(header.map(titleOf).filter((t) => t !== ""));
  const written = header.map(withoutColon);
  const needed = neededWidth(rows, from);
  // One answer for each differently written header: the first one's rows tell what its columns hold.
  const judged = new Map<string, boolean>();
  let aligned: (readonly string[])[] | null = null;
  for (let i = headerRow + 1; i < rows.length; i++) {
    const row = rows[i]!;
    const cells = filled(row);
    if (!wordy(cells, needed) || cells.some((c) => c.endsWith(":"))) continue;
    if (cells.filter((c) => titles.has(titleOf(c))).length < 2 || repeatsHeader(row, header)) continue;
    const key = JSON.stringify(row.map(titleOf));
    if (!judged.has(key)) {
      if (judged.size >= SECOND_HEADERS_CHECKED) continue;
      judged.set(key, headsSameTable(rows, headerRow, i, needed));
    }
    if (!judged.get(key)) continue;
    aligned ??= [...rows];
    aligned[i] = row.map((c, k) => (c.trim() === "" ? c : (written[k] ?? "")));
  }
  return aligned ?? rows;
}

/**
 * The table's header row at or after `from` (0-based), or null: a wide row of words, no values and no «key:».
 * Operations of a first table do not stay above a second table's header (IMP-01@PoC FR 5, #2293): when a «:» in a title
 * had ruled the first table's header out, dated rows follow it (two when its first cell is a «key:») and both rows head tables of
 * the same kind (`sameKind`), the header is the first one. Any other dated line above the header is the preamble's.
 */
export function findHeaderRow(rows: readonly (readonly string[])[], from: number): number | null {
  const needed = neededWidth(rows, from);
  const titled: number[] = [];
  for (let i = from; i < Math.min(rows.length, from + HEADER_SEARCH_ROWS); i++) {
    const cells = filled(rows[i]!);
    if (!wordy(cells, needed)) continue;
    if (cells.some((c) => c.endsWith(":"))) {
      titled.push(i);
      continue;
    }
    const first = titled.find((t) => headsSameTable(rows, t, i, needed));
    return first ?? i;
  }
  return null;
}

function labelOf(row: readonly string[]): string | null {
  const first = filled(row)[0];
  if (first === undefined) return null;
  // Only a «key:» is a label: the first cell of a line without one may be a client's name beside the account number.
  const colon = first.indexOf(":");
  if (colon < 0) return null;
  const key = first.slice(0, colon);
  if (key.includes("@")) return null;
  // FR 7: a period in the key («Виписка за березень 2026:») does not change the format.
  return normalizeHeaderCell(key)
    .split(" ")
    .filter((token) => !MONTHS.has(token))
    .join(" ");
}

/**
 * The signature of a table (rows as read): the header is the recipe's `headerRow` (0-based) or the one found after
 * `skipRows`; the preamble is the rows between them. Null when there is no header.
 */
export function formatSignature(
  rows: readonly (readonly string[])[],
  options: { readonly skipRows?: number; readonly headerRow?: number | null } = {},
): FormatSignature | null {
  const skip = options.skipRows ?? 0;
  const at = options.headerRow ?? findHeaderRow(rows, skip);
  if (at === null || at < 0 || at >= rows.length) return null;
  const headerCells = rows[at]!.slice(0, width(rows[at]!));
  const labels = new Set<string>();
  for (const row of rows.slice(Math.min(skip, at), at)) {
    const label = labelOf(row);
    const normal = label === null ? "" : normalizeHeaderCell(label);
    if (normal) labels.add(normal);
  }
  return {
    version: 1,
    columns: headerCells.length,
    header: headerCells.map(normalizeHeaderCell),
    labels: [...labels].sort(),
  };
}

/** The canonical text of a signature: what the fingerprint hashes. */
export function signatureText(signature: FormatSignature): string {
  return JSON.stringify(["fp", signature.version, signature.columns, signature.header, signature.labels]);
}

const round2 = (x: number): number => Math.round(x * 100) / 100;

/**
 * How alike two formats are, 0–1 (two decimals): 0.6 × the header cells equal at the same place, 0.2 × the ratio of the
 * column counts, 0.2 × the labels in common (Jaccard; none on both sides is alike).
 */
export function signatureSimilarity(a: FormatSignature, b: FormatSignature): number {
  const longest = Math.max(a.header.length, b.header.length, 1);
  let same = 0;
  for (let i = 0; i < Math.min(a.header.length, b.header.length); i++)
    if (a.header[i] === b.header[i]) same++;
  const columns = Math.min(a.columns, b.columns) / Math.max(a.columns, b.columns, 1);
  const union = new Set([...a.labels, ...b.labels]);
  const shared = a.labels.filter((l) => b.labels.includes(l)).length;
  const labels = union.size === 0 ? 1 : shared / union.size;
  return round2(0.6 * (same / longest) + 0.2 * columns + 0.2 * labels);
}

export type FormatMatch =
  | { readonly status: "match"; readonly similarity: 1 }
  | { readonly status: "changed"; readonly similarity: number }
  | { readonly status: "unknown"; readonly similarity: null };

/** FR 6: «збіг», «змінився» or «невідомо» (either side has no signature). */
export function compareSignatures(
  expected: FormatSignature | null,
  actual: FormatSignature | null,
): FormatMatch {
  if (!expected || !actual) return { status: "unknown", similarity: null };
  if (signatureText(expected) === signatureText(actual)) return { status: "match", similarity: 1 };
  return { status: "changed", similarity: signatureSimilarity(expected, actual) };
}
