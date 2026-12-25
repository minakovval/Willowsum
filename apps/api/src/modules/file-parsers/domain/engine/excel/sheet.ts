// One worksheet as records of the engine (ENG-13 FR 1, FR 4, FR 6): a record per filled row, one empty record per run
// of blank or missing rows, every record as wide as the widest filled column. Hidden rows are read and named.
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
  readonly used: { rows: number; lines: number; cells: number; bytes: number };
}

const LAST_ROW = 1_048_576;
const LAST_COLUMN = 16_384;
/** A formula is shown, never run: its start is enough. */
const MAX_FORMULA_CHARS = 100;

interface Filled extends Value {
  readonly column: number;
  readonly style: number;
}

interface Row {
  readonly line: number;
  readonly hidden: boolean;
  readonly cells: Filled[];
}

const isOn = (value: string | undefined): boolean => value === "1" || value === "true";

const whole = (text: string, most: number): number => {
  const value = /^\d{1,9}$/.test(text) ? Number(text) : 0;
  return value >= 1 && value <= most ? value : refuse();
};

/** `BC12` as the column from 0; the row in it must be the row the cell stands in. */
function columnOf(reference: string, line: number): number {
  const found = /^([A-Z]{1,3})(\d{1,7})$/.exec(reference);
  if (!found || Number(found[2]) !== line) return refuse();
  let column = 0;
  for (const letter of found[1]!) column = column * 26 + letter.charCodeAt(0) - 64;
  return column <= LAST_COLUMN ? column - 1 : refuse();
}

/** The parts of the cell being read; null where the element is not there. */
interface Raw {
  type: string;
  style: number;
  column: number;
  value: string[] | null;
  formula: string[] | null;
  inline: string[] | null;
}

function valueOf(raw: Raw, book: BookContext): Value {
  const stored = raw.type === "inlineStr" ? raw.inline : raw.value;
  const text = stored?.join("") ?? "";
  // An empty stored string is a text a formula may give (`IF(…;"")`); of any other type it is no value.
  if (stored === null || (text === "" && raw.type !== "str" && raw.type !== "inlineStr")) {
    return raw.formula
      ? { text: `=${raw.formula.join("").slice(0, MAX_FORMULA_CHARS)}`, kind: CELL_KINDS.formula }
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
function count(value: Value, row: Row, column: number, book: BookContext): void {
  const { used } = book;
  if (column >= TABLE_LIMITS.maxColumns) refuse("too-many-columns");
  if (value.text.length > TABLE_LIMITS.maxCellChars) refuse("too-large");
  used.bytes += Buffer.byteLength(value.text, "utf8") + 1;
  if (used.bytes > MAX_TEXT_BYTES) refuse("too-large");
  if (row.cells.length === 0 && ++used.rows > TABLE_LIMITS.maxRows) refuse("too-many-rows");
  if (++used.cells > TABLE_LIMITS.maxCells) refuse("too-many-cells");
}

/** The filled rows in the file's order, and the hidden columns as ranges. */
function rowsOf(bytes: Uint8Array, book: BookContext) {
  const xml = new XmlReader(bytes);
  const rows: Row[] = [];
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
      } else if (name === "col" && !data) {
        if (isOn(xml.get("hidden"))) {
          hidden.push([whole(xml.get("min") ?? "", LAST_COLUMN), whole(xml.get("max") ?? "", LAST_COLUMN)]);
        }
      } else if (name === "row" && data) {
        if (row) refuse();
        const stated = xml.get("r");
        line = stated === undefined ? line + 1 : whole(stated, LAST_ROW);
        if (line > LAST_ROW || seenRows.has(line)) refuse();
        seenRows.add(line);
        seenColumns = new Set();
        column = -1;
        row = { line, hidden: isOn(xml.get("hidden")) || xml.get("ht") === "0", cells: [] };
        rowDepth = depth;
      } else if (name === "c" && data) {
        if (!row || cell) refuse();
        const reference = xml.get("r");
        column = reference === undefined ? column + 1 : columnOf(reference, line);
        if (column >= LAST_COLUMN || seenColumns.has(column)) refuse();
        seenColumns.add(column);
        const style = xml.get("s") === undefined ? 0 : whole(String(Number(xml.get("s")) + 1), 65_536) - 1;
        cell = { type: xml.get("t") ?? "n", style, column, value: null, formula: null, inline: null };
        cellDepth = depth;
      } else if (cell && depth === cellDepth + 1) {
        if (name === "v") into = cell.value = cell.value === null ? [] : refuse();
        else if (name === "f") into = cell.formula = cell.formula === null ? [] : refuse();
        else if (name === "is") cell.inline ??= [];
      } else if (cell?.inline) {
        if (name === "rPh") phonetic++;
        else if (name === "t" && !phonetic) into = cell.inline;
      }
    } else {
      if (name === "rPh" && phonetic) phonetic--;
      into = null;
      if (cell && depth === cellDepth - 1) {
        const value = valueOf(cell, book);
        // A cell that is only styled is not filled: it sets no width and no ceiling.
        if (value.text !== "") {
          count(value, row!, cell.column, book);
          row!.cells.push({ ...value, column: cell.column, style: cell.style });
        }
        cell = null;
      } else if (row && depth === rowDepth - 1) {
        if (row.cells.length > 0) rows.push(row);
        row = null;
      } else if (data && depth === data - 1) data = 0;
    }
  }
  if (!sheetData) refuse();
  return { rows: rows.sort((a, b) => a.line - b.line), hidden };
}

export function readSheet(bytes: Uint8Array, book: BookContext): SheetCells {
  const { rows, hidden } = rowsOf(bytes, book);
  let width = 0;
  for (const row of rows) for (const cell of row.cells) width = Math.max(width, cell.column + 1);
  let records = rows.length;
  rows.forEach((row, i) => {
    if (row.line > (rows[i - 1]?.line ?? 0) + 1) records++;
  });
  // The cells with padding, before any of them is made.
  book.used.lines += records;
  if (book.used.lines > TABLE_LIMITS.maxLines) refuse("too-many-rows");
  const padded = records * width - rows.reduce((sum, row) => sum + row.cells.length, 0);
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
  const add = (line: number, lines: number, filled: readonly Filled[]) => {
    const cells = new Array<string>(width).fill("");
    const kinds = new Uint8Array(width);
    const styles = new Uint16Array(width);
    for (const cell of filled) {
      cells[cell.column] = cell.text;
      kinds[cell.column] = cell.kind;
      styles[cell.column] = cell.style;
    }
    sheet.records.push({ cells, line, lines, marks: [] });
    sheet.kinds.push(kinds);
    sheet.styleIndexes.push(styles);
  };
  let next = 1;
  for (const row of rows) {
    if (row.line > next) add(next, row.line - next, []);
    if (row.hidden) sheet.hiddenRecords.push(sheet.records.length);
    add(row.line, 1, row.cells);
    next = row.line + 1;
  }
  return sheet;
}
