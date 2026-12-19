/**
 * IMP-09@PoC (wave 2, row 141): the pure part of the rule editor (S-172). The recipe is data (IMP-06): the editor edits a
 * plain object and sends it as it is; the server checks it. Rows and columns are numbered from 1, as in a spreadsheet.
 * The only counting here is how many cells of a column are valid under a date or number format (FR 5, AC3); no money is
 * computed and no cell is logged.
 */
export const COLUMN_ROLES = [
  "date",
  "value-date",
  "amount",
  "debit",
  "credit",
  "balance",
  "currency",
  "description",
  "counterparty",
  "reference",
  "status",
  // IMP-09@main-flows FR 3: the bank statement's own columns, in the server's order (IMP-06@main-flows FR 1).
  "fee",
  "original-amount",
  "original-currency",
  "exchange-rate",
  "bank-category",
  "mcc",
  "account",
  "category",
  "subcategory",
  "transfer-flag",
  "note",
  "tags",
  "ignore",
] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];

export type DateOrder = "dmy" | "mdy" | "ymd";
export type SignMode = "auto" | "as-printed" | "invert" | "indicator";

export interface Recipe {
  schemaVersion: number;
  file?: {
    encoding?: string;
    delimiter?: string;
    quote?: string;
    sheet?: string;
    skipRows?: number;
    headerRow?: number | null;
    footerRows?: number;
    footerPattern?: string;
  };
  columns?: { column: number; role: string; header?: string }[];
  dates?: { format?: string; order?: string; baseYear?: number; timeZone?: string };
  numbers?: { decimalSeparator?: string; thousandsSeparator?: string; ambiguousIntegers?: string };
  sign?: { mode: string; column?: number; outValues?: string[]; inValues?: string[] };
  [group: string]: unknown;
}

export const emptyRecipe = (): Recipe => ({ schemaVersion: 1, sign: { mode: "auto" } });

export const roleOf = (r: Recipe, column: number): string =>
  r.columns?.find((c) => c.column === column)?.role ?? "";

/** The role of a column; `""` removes its rule. A column has one rule (the server refuses a duplicate). */
export function withRole(r: Recipe, column: number, role: string): Recipe {
  const rest = (r.columns ?? []).filter((c) => c.column !== column);
  const columns = role === "" ? rest : [...rest, { column, role }].sort((a, b) => a.column - b.column);
  const others: Recipe = { ...r };
  delete others.columns;
  return columns.length > 0 ? { ...others, columns } : others;
}

export function withFile(r: Recipe, patch: NonNullable<Recipe["file"]>): Recipe {
  const file: Record<string, unknown> = { ...r.file, ...patch };
  for (const k of Object.keys(file)) if (file[k] === undefined || file[k] === "") delete file[k];
  return { ...r, file };
}

export const withDates = (r: Recipe, patch: NonNullable<Recipe["dates"]>): Recipe => ({
  ...r,
  dates: { ...r.dates, ...patch },
});
export const withNumbers = (r: Recipe, patch: NonNullable<Recipe["numbers"]>): Recipe => ({
  ...r,
  numbers: { ...r.numbers, ...patch },
});
export const withSign = (r: Recipe, patch: Partial<NonNullable<Recipe["sign"]>>): Recipe => ({
  ...r,
  sign: { ...r.sign, ...patch, mode: patch.mode ?? r.sign?.mode ?? "auto" },
});

/** FR 4, AC2: the row is the header; the rows above it are skipped by the server. */
export const markHeader = (r: Recipe, row: number): Recipe => withFile(r, { headerRow: row });
/** FR 4: the table starts at the row: the rows above are skipped and the file has no header row of its own. */
export const markStart = (r: Recipe, row: number): Recipe =>
  withFile(r, { skipRows: row - 1, headerRow: null });
/** FR 4: the row and those below it are totals (the number of rows counted from the end of the table). */
export const markFooter = (r: Recipe, row: number, totalRows: number): Recipe =>
  withFile(r, { footerRows: Math.max(totalRows - row + 1, 0) });

export const listOf = (text: string): string[] =>
  text
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");

/* ---- the raw table of a text file, read in the browser (FR 2, EC1) ---- */

const LABELS: Record<string, string> = {
  "utf-8": "utf-8",
  "utf-16le": "utf-16le",
  "utf-16be": "utf-16be",
  "windows-1251": "windows-1251",
  "windows-1252": "windows-1252",
  cp866: "ibm866",
  "koi8-u": "koi8-u",
};

/** The text of the bytes in the recipe's encoding; `auto` is UTF-8, or Windows-1251 when the bytes are not UTF-8. */
export function decodeBytes(bytes: Uint8Array, encoding: string | undefined): string {
  if (encoding && encoding !== "auto" && LABELS[encoding])
    return new TextDecoder(LABELS[encoding]).decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1251").decode(bytes);
  }
}

/** The delimiter that splits the first lines into the most equal, widest rows. */
export function detectDelimiter(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .slice(0, 10)
    .filter((l) => l !== "");
  let best = ",";
  let score = 0;
  for (const d of [",", ";", "\t", "|"]) {
    const counts = lines.map((l) => l.split(d).length - 1);
    const first = counts[0] ?? 0;
    const s = first > 0 && counts.every((c) => c === first) ? first : 0;
    if (s > score) {
      score = s;
      best = d;
    }
  }
  return best;
}

export interface TextTable {
  readonly rows: readonly string[][];
  readonly width: number;
  readonly truncated: boolean;
}

/** Splits delimited text into cells (a quote may hold the delimiter and line breaks), at most `maxRows` rows. */
export function parseDelimited(text: string, delimiter: string, quote: string, maxRows: number): TextTable {
  const q = quote === "none" ? "" : quote;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuote = false;
  let i = 0;
  let truncated = false;
  const endRow = () => {
    row.push(cell);
    cell = "";
    if (!(row.length === 1 && row[0] === "")) rows.push(row);
    row = [];
  };
  for (; i < text.length; i++) {
    if (rows.length >= maxRows) {
      truncated = true;
      break;
    }
    const ch = text[i]!;
    if (inQuote) {
      if (ch === q) {
        if (text[i + 1] === q) {
          cell += q;
          i++;
        } else inQuote = false;
      } else cell += ch;
    } else if (q !== "" && ch === q && cell === "") inQuote = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else cell += ch;
  }
  if (!truncated && (cell !== "" || row.length > 0)) endRow();
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  return { rows, width, truncated };
}

/* ---- the valid values of a format (FR 5, AC3) ---- */

const DATE = /^(\d{1,4})[./\-\s](\d{1,2})[./\-\s](\d{1,4})/;

/** Whether the text is a date when read in the order (day-month-year, month-day-year, year-month-day). */
export function validDate(cell: string, order: DateOrder): boolean {
  const m = DATE.exec(cell.trim());
  if (!m) return false;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [d, mo, y] = order === "dmy" ? [a, b, c] : order === "mdy" ? [b, a, c] : [c, b, a];
  if (order === "ymd" ? m[1]!.length !== 4 : m[3]!.length !== 4 && m[3]!.length !== 2) return false;
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y < 100 ? 2000 + y : y, mo, 0)).getUTCDate();
}

export const countValidDates = (cells: readonly string[], order: DateOrder): number =>
  cells.filter((c) => validDate(c, order)).length;

/** Whether the text is a number written with the separators (a sign, a currency word or symbol around it is allowed). */
export function validNumber(cell: string, decimal: string, thousands: string): boolean {
  const core = cell.replace(/[\s\u00a0]*[^\d\s\u00a0.,'+-]+[\s\u00a0]*/gu, "").trim();
  if (!/\d/.test(core)) return false;
  const group = thousands === "none" ? "" : thousands === " " ? "[\\s\\u00a0]" : `\\${thousands}`;
  const dec = `\\${decimal}`;
  const int = group ? `(?:\\d{1,3}(?:${group}\\d{3})+|\\d+)` : "\\d+";
  return new RegExp(`^[+-]?${int}(?:${dec}\\d+)?$`).test(core);
}

export const countValidNumbers = (cells: readonly string[], decimal: string, thousands: string): number =>
  cells.filter((c) => validNumber(c, decimal, thousands)).length;

/** The cells of a column below the header row (1-based column), as the rows hold them. */
export function columnCells(
  rows: readonly (readonly string[])[],
  column: number,
  fromIndex: number,
): string[] {
  return rows.slice(fromIndex).map((r) => r[column - 1] ?? "");
}

/* ---- the recipe's errors (FR 10) ---- */

export interface RecipeProblem {
  readonly code: string;
  readonly path: string;
}

/** The editor field a path belongs to: `file.skipRows` → `file.skipRows`, `columns[3].role` → `columns[3]`. */
export function fieldOfPath(path: string): string {
  const m = /^(columns\[\d+\])/.exec(path);
  return m ? m[1]! : path;
}

/** The column (1-based) an error `columns[i]…` points at, through the recipe's `i`-th rule. */
export function columnOfPath(recipe: Recipe, path: string): number | null {
  const m = /^columns\[(\d+)\]/.exec(path);
  return m ? (recipe.columns?.[Number(m[1])]?.column ?? null) : null;
}
