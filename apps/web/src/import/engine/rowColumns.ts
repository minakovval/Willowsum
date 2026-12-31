import type { Answers, Reading } from "./readingApi.ts";
import { fieldKey } from "./cardModel.ts";

/** ENG-08@engine FR 2: which table, cells and columns the row of the card is shown with. Pure. */
type Table = Reading["tables"][number];
type Column = Table["columns"][number];
type FileLine = { readonly row: number; readonly cells: readonly string[] };

export const headerText = (header: string | null | undefined): string =>
  (header ?? "").replace(/[\p{Cf}\p{Cc}\s]+/gu, " ").trim();

/** The table of a row of the file; null — it cannot be told. */
export function tableOfRow(reading: Reading, row: number): Table | null {
  const record = reading.lines.find((l) => l.row === row)?.record;
  if (record === undefined) return reading.tables.length === 1 ? reading.tables[0]! : null;
  return reading.tables.filter((t) => t.firstRecord <= record).at(-1) ?? null;
}

/**
 * The cells of `row` in the order of `columns`, or null where the original does not prove whose they are: a column
 * number indexes the cells of the file, checked by a row of the table's own names above.
 */
export function alignedCells(
  columns: readonly Column[],
  rows: readonly FileLine[],
  row: number,
): readonly string[] | null {
  const cells = rows.find((r) => r.row === row)?.cells;
  if (!cells) return null;
  const names = columns.map((c) => headerText(c.header));
  const fits = (header: readonly string[]) =>
    columns.every((c, i) => c.column >= header.length || headerText(header[c.column]) === names[i]);
  const proven = names.every((n) => n === "") || rows.some((r) => r.row < row && fits(r.cells));
  return proven ? columns.map((c) => cells[c.column] ?? "") : null;
}

const AMOUNTS = ["amount", "amount-in-currency", "debit", "credit"];
const DATES = ["date", "posting-date"];
/** The roles a question is about when its answers name no column. */
const ABOUT: Readonly<Record<string, readonly string[]>> = {
  direction: [...AMOUNTS, "direction"],
  "date-order": DATES,
  year: DATES,
  "old-year": DATES,
  number: [...AMOUNTS, "balance"],
  fee: ["fee"],
  currency: ["currency"],
  "row-currency": ["currency"],
  balance: ["balance"],
  state: ["state"],
};

/** The columns one answer names. */
function named(a: NonNullable<Answers["tables"]>[string] | undefined): number[] {
  const { amount, balance } = (a?.roles ?? {}) as { amount?: unknown; balance?: unknown };
  const sums = amount && typeof amount === "object" ? Object.values(amount) : [amount];
  return [a?.primaryDate, balance, ...sums].filter((x) => typeof x === "number");
}

/** The columns of the table the card's fields (`keys` as `CardField.key`; «row» — every open one) are about. */
export function askedColumns(
  reading: Reading,
  firstRecord: number,
  keys: readonly string[],
): ReadonlySet<number> {
  const out = new Set<number>();
  const columns = reading.tables.find((t) => t.firstRecord === firstRecord)?.columns ?? [];
  for (const f of reading.open) {
    const key = fieldKey(f);
    if (!f.blocks || !keys.some((k) => k === "row" || k === key || k === `${key}:${f.example}`)) continue;
    const answers = f.variants.map((v) => named(v.answers.tables?.[String(firstRecord)]));
    // What every variant names was answered before, unless there is only one.
    const own = answers.flat().filter((c) => answers.length < 2 || !answers.every((a) => a.includes(c)));
    const found =
      own.length > 0
        ? own
        : columns.filter((c) => c.role && ABOUT[f.field]?.includes(c.role)).map((c) => c.column);
    for (const c of found) out.add(c);
  }
  return out;
}

const RANKS = [DATES, ["description"], AMOUNTS, ["currency"], ["balance"]];

export interface Shown {
  readonly column: number;
  readonly header: string;
  readonly role: string | null;
  readonly cell: string;
}

/** The whole row and its few useful columns, both in the file's order. */
export function visibleColumns(
  columns: readonly Column[],
  cells: readonly string[],
  asked: ReadonlySet<number>,
): { readonly all: readonly Shown[]; readonly few: readonly Shown[] } {
  const all = columns
    .map((c, i) => ({
      column: c.column,
      header: headerText(c.header),
      role: c.role,
      cell: cells[i] ?? "",
    }))
    .filter((c) => c.header !== "" || c.cell.trim() !== "");
  /** Infinity — nothing to show among the few. */
  const rank = (c: Shown) => {
    if (asked.has(c.column)) return 0;
    const at = RANKS.findIndex((roles) => roles.includes(c.role ?? ""));
    if (at >= 0) return at + 1;
    return c.cell.trim() === "" ? Infinity : RANKS.length + 1;
  };
  const ranked = all
    .filter((c) => rank(c) < Infinity)
    .sort((a, b) => rank(a) - rank(b) || a.column - b.column);
  const few = new Set(ranked.slice(0, Math.max(6, asked.size)));
  return { all, few: all.filter((c) => few.has(c)) };
}

/** Right-aligned as a sum: by the role, or a column of no role whose cell is written as a number. */
export const isSum = ({ role, cell }: Shown): boolean =>
  [...AMOUNTS, "balance", "fee", "price", "quantity"].includes(role ?? "") ||
  ((role === null || role === "unused") && /^[-−+]?\d{1,3}([\s']?\d{3})*([.,]\d{1,2})?$/.test(cell.trim()));
