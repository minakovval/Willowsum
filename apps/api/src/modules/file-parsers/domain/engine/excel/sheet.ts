// One worksheet as records of the engine (ENG-13 FR 1, FR 4, FR 6): a record per filled row, one empty record per run
// of blank or missing rows, every record as wide as the widest filled column. Hidden rows are read and named. A cell in
// the range of an array or shared formula that has no value of its own is a formula without a value.
import { TABLE_LIMITS } from "../../table.ts";
import type { SplitRecord } from "../table/records.ts";
import { MAX_TEXT_BYTES, tableRefusal } from "../text/read-text.ts";
import { refuse } from "./refusal.ts";
import type { CellStyle } from "./styles.ts";
import { CELL_KINDS, isoValue, numberValue, unescaped, type CellKind, type Value } from "./values.ts";
import { XmlReader } from "./xml.ts";

export interface SheetCells {
  /** A record's line is Excel's row number. */
  readonly records: SplitRecord[];
  /** By record and column: `CELL_KINDS` and the index of the cell's style. */
  readonly kinds: Uint8Array[];
  readonly styleIndexes: Uint16Array[];
  readonly hiddenRecords: number[];
  /** Columns from 0, among those the records have. */
  readonly hiddenColumns: number[];
}

/** What the sheets of one book share; the ceilings are of the file, all sheets together. */
export interface BookContext {
  readonly strings: readonly string[];
  readonly styles: readonly CellStyle[];
  readonly date1904: boolean;
  /** `ranged`: the area of all formula ranges. */
  readonly used: { rows: number; lines: number; cells: number; bytes: number; ranged: number };
}

const LAST_ROW = 1_048_576;
const LAST_COLUMN = 16_384;
/** A formula is shown, never run: its start is enough. */
const MAX_FORMULA_CHARS = 100;

/** The filled cells of a row, as parallel lists: a sheet may hold the maximum of cells. */
interface Row {
  readonly line: number;
  hidden: boolean;
  readonly columns: number[];
  readonly texts: string[];
  readonly kinds: CellKind[];
  readonly styles: number[];
  /** Columns with a value of their own; made only for a row a formula range covers. */
  taken?: Set<number>;
}

/** The cells a formula fills, from 0 in columns. */
interface Range {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
  readonly text: string;
}

const rowAt = (line: number, hidden: boolean): Row => ({
  line,
  hidden,
  columns: [],
  texts: [],
  kinds: [],
  styles: [],
});

const isOn = (value: string | undefined): boolean => value === "1" || value === "true";

const whole = (text: string, most: number): number => {
  const value = /^\d{1,9}$/.test(text) ? Number(text) : 0;
  return value >= 1 && value <= most ? value : refuse();
};

/** `BC12` as the column from 0 and the row. */
function placeOf(reference: string): { column: number; line: number } {
  const found = /^([A-Z]{1,3})(\d{1,7})$/.exec(reference);
  if (!found) return refuse();
  let column = 0;
  for (const letter of found[1]!) column = column * 26 + letter.charCodeAt(0) - 64;
  const line = whole(found[2]!, LAST_ROW);
  return column <= LAST_COLUMN ? { column: column - 1, line } : refuse();
}

function rangeOf(reference: string, text: string): Range {
  const [first, last = first, ...more] = reference.split(":");
  const from = placeOf(first!);
  const to = placeOf(last!);
  if (more.length > 0 || to.line < from.line || to.column < from.column) refuse();
  return { top: from.line, left: from.column, bottom: to.line, right: to.column, text };
}

/** The parts of the cell being read; null where the element is not there. */
interface Raw {
  type: string;
  style: number;
  column: number;
  value: string[] | null;
  formula: string[] | null;
  /** The range the formula fills, as written. */
  range: string | null;
  inline: string[] | null;
}

const formulaText = (parts: readonly string[]): string => `=${parts.join("").slice(0, MAX_FORMULA_CHARS)}`;

function valueOf(raw: Raw, book: BookContext): Value {
  const stored = raw.type === "inlineStr" ? raw.inline : raw.value;
  const text = stored?.join("") ?? "";
  // An empty stored string is a text a formula may give (`IF(…;"")`); of any other type it is no value.
  if (stored === null || (text.trim() === "" && raw.type !== "str" && raw.type !== "inlineStr")) {
    return raw.formula
      ? { text: formulaText(raw.formula), kind: CELL_KINDS.formula }
      : { text: "", kind: CELL_KINDS.empty };
  }
  const kept = (value: string, kind: CellKind): Value => ({ text: value, kind });
  switch (raw.type) {
    case "n":
      return numberValue(text, book.styles[raw.style]?.shows ?? null, book.date1904);
    case "s": {
      const index = /^\d{1,9}$/.test(text.trim()) ? Number(text) : -1;
      return kept(book.strings[index] ?? refuse(), CELL_KINDS.text);
    }
    case "str":
    case "inlineStr":
      return kept(unescaped(text), CELL_KINDS.text);
    case "b":
      if (/^(?:1|true)$/.test(text)) return kept("TRUE", CELL_KINDS.boolean);
      return /^(?:0|false)$/.test(text) ? kept("FALSE", CELL_KINDS.boolean) : kept(text, CELL_KINDS.text);
    case "e":
      return kept(text, CELL_KINDS.error);
    case "d":
      return isoValue(text);
    default:
      return refuse();
  }
}

/** The ceilings that grow cell by cell. */
function fill(row: Row, column: number, value: Value, style: number, book: BookContext): void {
  const { used } = book;
  if (column >= TABLE_LIMITS.maxColumns) refuse("too-many-columns");
  if (value.text.length > TABLE_LIMITS.maxCellChars) refuse("too-large");
  used.bytes += Buffer.byteLength(value.text, "utf8") + 1;
  if (used.bytes > MAX_TEXT_BYTES) refuse("too-large");
  if (row.columns.length === 0 && ++used.rows > TABLE_LIMITS.maxRows) refuse("too-many-rows");
  if (++used.cells > TABLE_LIMITS.maxCells) refuse("too-many-cells");
  row.columns.push(column);
  row.texts.push(value.text);
  row.kinds.push(value.kind);
  row.styles.push(style);
}

/**
 * Makes every cell of a formula range that has no value of its own a formula without a value, also where the file has no
 * element for it.
 */
function fillRanges(
  ranges: readonly Range[],
  rows: Map<number, Row>,
  /** Cells that hold an empty text, by row; and the hidden rows that hold nothing yet. */
  blanks: ReadonlyMap<number, readonly number[]>,
  hiddenLines: ReadonlySet<number>,
  book: BookContext,
): void {
  for (const { top, left, bottom, right, text } of ranges) {
    const value: Value = { text, kind: CELL_KINDS.formula };
    for (let line = top; line <= bottom; line++) {
      let row = rows.get(line);
      if (!row) rows.set(line, (row = rowAt(line, hiddenLines.has(line))));
      row.taken ??= new Set([...row.columns, ...(blanks.get(line) ?? [])]);
      for (let column = left; column <= right; column++) {
        if (row.taken.has(column)) continue;
        row.taken.add(column);
        fill(row, column, value, 0, book);
      }
    }
  }
}

/** The filled rows in the file's order, and the hidden columns as ranges. */
function rowsOf(bytes: Uint8Array, book: BookContext) {
  const xml = new XmlReader(bytes);
  const rows = new Map<number, Row>();
  const ranges: Range[] = [];
  const blanks = new Map<number, number[]>();
  const hiddenLines = new Set<number>();
  /** `zeroHeight`: a row is hidden unless its element says otherwise. */
  let zeroHeight = false;
  const hidden: [number, number][] = [];
  const seenRows = new Set<number>();
  let seenColumns = new Set<number>();
  let data = 0;
  let sheetData = false;
  let line = 0;
  let column = -1;
  let row: Row | null = null;
  let rowDepth = 0;
  let cell: Raw | null = null;
  let cellDepth = 0;
  /** Where the text of the current element goes. */
  let into: string[] | null = null;
  let phonetic = 0;
  for (let event = xml.next(); event !== null; event = xml.next()) {
    const { name, depth } = xml;
    if (event === "text") into?.push(xml.text);
    else if (event === "open") {
      if (depth === 1 && name !== "worksheet") refuse();
      if (depth === 2 && name === "sheetData") {
        if (sheetData) refuse();
        sheetData = true;
        data = depth;
      } else if (name === "sheetFormatPr" && !data) {
        zeroHeight = isOn(xml.get("zeroHeight"));
      } else if (name === "col" && !data) {
        if (isOn(xml.get("hidden"))) {
          hidden.push([whole(xml.get("min") ?? "", LAST_COLUMN), whole(xml.get("max") ?? "", LAST_COLUMN)]);
          // Each column is named once at most.
          if (hidden.length > LAST_COLUMN) refuse();
        }
      } else if (name === "row" && data) {
        if (row) refuse();
        const stated = xml.get("r");
        line = stated === undefined ? line + 1 : whole(stated, LAST_ROW);
        if (line > LAST_ROW || seenRows.has(line)) refuse();
        seenRows.add(line);
        seenColumns = new Set();
        column = -1;
        const state = xml.get("hidden");
        const isHidden = isOn(state) || xml.get("ht") === "0" || (zeroHeight && state === undefined);
        if (isHidden) hiddenLines.add(line);
        row = rowAt(line, isHidden);
        rowDepth = depth;
      } else if (name === "c" && data) {
        if (!row || cell) refuse();
        const reference = xml.get("r");
        const place = reference === undefined ? { column: column + 1, line } : placeOf(reference);
        // The row in the reference must be the row the cell stands in.
        if (place.line !== line) refuse();
        column = place.column;
        if (column >= LAST_COLUMN || seenColumns.has(column)) refuse();
        seenColumns.add(column);
        const stated = xml.get("s") ?? "0";
        const style = /^\d{1,5}$/.test(stated) && Number(stated) <= 65_535 ? Number(stated) : refuse();
        const type = xml.get("t") ?? "n";
        cell = { type, style, column, value: null, formula: null, range: null, inline: null };
        cellDepth = depth;
      } else if (cell && depth === cellDepth + 1) {
        if (name === "v") into = cell.value = cell.value === null ? [] : refuse();
        else if (name === "f") {
          into = cell.formula = cell.formula === null ? [] : refuse();
          cell.range = xml.get("ref") ?? null;
        } else if (name === "is") cell.inline ??= [];
      } else if (cell?.inline) {
        if (name === "rPh") phonetic++;
        else if (name === "t" && !phonetic) into = cell.inline;
      }
    } else {
      if (name === "rPh" && phonetic) phonetic--;
      into = null;
      if (cell && depth === cellDepth - 1) {
        const value = valueOf(cell, book);
        if (cell.range !== null) {
          const range = rangeOf(cell.range, formulaText(cell.formula!));
          // A range is a few bytes that may name billions of cells: the area of all of them is bounded first.
          book.used.ranged += (range.bottom - range.top + 1) * (range.right - range.left + 1);
          if (book.used.ranged > TABLE_LIMITS.maxCells) refuse("too-many-cells");
          ranges.push(range);
        }
        // A cell that is only styled is not filled: it sets no width and no ceiling.
        if (value.text !== "") fill(row!, cell.column, value, cell.style, book);
        else if (value.kind !== CELL_KINDS.empty) {
          const found = blanks.get(line);
          if (found) found.push(cell.column);
          else blanks.set(line, [cell.column]);
        }
        cell = null;
      } else if (row && depth === rowDepth - 1) {
        if (row.columns.length > 0) rows.set(row.line, row);
        row = null;
      } else if (data && depth === data - 1) data = 0;
    }
  }
  if (!sheetData) refuse();
  fillRanges(ranges, rows, blanks, hiddenLines, book);
  const filled = [...rows.values()].filter((found) => found.columns.length > 0);
  return { rows: filled.sort((a, b) => a.line - b.line), hidden };
}

export function readSheet(bytes: Uint8Array, book: BookContext): SheetCells {
  const { rows, hidden } = rowsOf(bytes, book);
  let width = 0;
  for (const row of rows) for (const column of row.columns) width = Math.max(width, column + 1);
  let records = rows.length;
  rows.forEach((row, i) => {
    if (row.line > (rows[i - 1]?.line ?? 0) + 1) records++;
  });
  // The cells with padding, before any of them is made.
  book.used.lines += records;
  if (book.used.lines > TABLE_LIMITS.maxLines) refuse("too-many-rows");
  const padded = records * width - rows.reduce((sum, row) => sum + row.columns.length, 0);
  book.used.cells += Math.max(padded, 0);
  const over = tableRefusal({ rows: book.used.rows, columns: width, cells: book.used.cells });
  if (over) refuse(over);

  const sheet: SheetCells = {
    records: [],
    kinds: [],
    styleIndexes: [],
    hiddenRecords: [],
    hiddenColumns: Array.from({ length: width }, (_, i) => i).filter((i) =>
      hidden.some(([min, max]) => i + 1 >= min && i + 1 <= max),
    ),
  };
  const add = (line: number, lines: number, row?: Row) => {
    const cells = new Array<string>(width).fill("");
    const kinds = new Uint8Array(width);
    const styles = new Uint16Array(width);
    row?.columns.forEach((column, i) => {
      cells[column] = row.texts[i]!;
      kinds[column] = row.kinds[i]!;
      styles[column] = row.styles[i]!;
    });
    sheet.records.push({ cells, line, lines, marks: [] });
    sheet.kinds.push(kinds);
    sheet.styleIndexes.push(styles);
  };
  let next = 1;
  for (const row of rows) {
    if (row.line > next) add(next, row.line - next);
    if (row.hidden) sheet.hiddenRecords.push(sheet.records.length);
    add(row.line, 1, row);
    next = row.line + 1;
  }
  return sheet;
}
