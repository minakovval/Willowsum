// The tables of one reading (ENG-02 FR 5, FR 7): where each starts and ends, its header lines and the shapes of its
// columns. Nothing here names a column's role: that needs words or proof and belongs to the caller. One pass forwards,
// and every record is looked at a bounded number of times. A record that no table takes stays visible to the ledger.
import type { TableLayout } from "../layout.ts";
import type { CellShape } from "./shape.ts";
import { extentOf, isNoValue, rowShape, valueShape } from "./values.ts";

/** ENG-02 FR 5: a header has at most this many lines. */
export const MAX_HEADER_LINES = 3;
/** How many data records under a title are looked at to tell whether it heads them. */
const HEADER_LOOKAHEAD = 5;

/**
 * `possible-header`: a title inside a table that may start another one, or a header line with a digit, which may be a row
 * whose amount has an unknown form. `other-width-run`: these records may start another table.
 */
export interface TableDoubt {
  readonly kind: "possible-header" | "other-width-run";
  readonly record: number;
}

export interface FoundTable {
  /** Repeated ones included. */
  readonly headerRecords: readonly number[];
  readonly firstRecord: number;
  readonly lastRecord: number;
  readonly columns: number;
  /** For each column, how many records of the usual width have each shape. */
  readonly shapes: readonly Readonly<Record<CellShape, number>>[];
  readonly doubts: readonly TableDoubt[];
}

type Cells = readonly (readonly string[])[];

interface Info {
  readonly length: number;
  readonly extent: number;
  readonly filled: number;
  /** Two or more cells with a date or a figure among them. */
  readonly data: boolean;
  /** Both a date and a figure. */
  readonly strong: boolean;
  /** Words only: it may be a header line. */
  readonly title: boolean;
  /** A title but for the digits inside its words («Amount 2026»). */
  readonly numbered: boolean;
}

function infoOf(cells: readonly string[]): Info {
  let filled = 0;
  let date = false;
  let figure = false;
  let digits = false;
  let mark = false;
  for (const cell of cells) {
    if (cell.trim() === "") continue;
    filled++;
    const shape = rowShape(cell);
    if (shape === "date") date = true;
    else if (shape === "figure") figure = true;
    // A «no value» mark is a row's, not a header's.
    else if (isNoValue(cell)) mark = true;
    else if (/\d\d/.test(cell)) digits = true;
  }
  const wide = cells.length >= 2 && filled >= 2;
  return {
    length: cells.length,
    extent: extentOf(cells),
    filled,
    data: wide && (date || figure),
    strong: wide && date && figure,
    title: wide && !date && !figure && !mark && !digits,
    numbered: wide && !date && !figure && !mark && digits,
  };
}

/** The same number of cells, trailing empty ones aside. */
const compatible = (a: Info, b: Info): boolean =>
  Math.max(a.extent, b.extent) <= Math.min(a.length, b.length);

const keyOf = (cells: readonly string[]): string =>
  cells
    .slice(0, extentOf(cells))
    .map((cell) => cell.trim())
    .join("\u0000");

const SHAPE_BIT = { date: 1, figure: 2, currency: 0, text: 0, empty: 0 } as const;

interface Draft {
  readonly headers: number[];
  readonly keys: Set<string>;
  /** The words of the header cells. */
  readonly words: ReadonlySet<string>;
  readonly first: number;
  last: number;
  /** Data records that can anchor a table. */
  anchors: number;
  records: number;
  /** Data records with three filled cells or more. */
  full: number;
  readonly widths: Map<number, number>;
  /** Per column, the date and figure bits met so far. */
  readonly seen: number[];
  readonly doubts: TableDoubt[];
}

const wordOf = (cell: string): string => cell.trim().toLowerCase();

const draft = (headers: number[], cells: Cells, first: number): Draft => ({
  headers,
  keys: new Set(headers.map((index) => keyOf(cells[index]!))),
  words: new Set(headers.flatMap((index) => cells[index]!.map(wordOf)).filter((word) => word !== "")),
  first,
  last: first,
  anchors: 0,
  records: 0,
  full: 0,
  widths: new Map(),
  seen: [],
  doubts: [],
});

function usualWidth(table: Draft): number {
  let width = 0;
  let most = 0;
  for (const [length, count] of table.widths) {
    if (count > most || (count === most && length > width)) [width, most] = [length, count];
  }
  return width;
}

/** The header line right above the first record, or what most records have. */
const columnsOf = (table: Draft, cells: Cells): number =>
  table.headers.length > 0 ? cells[table.first - 1]!.length : usualWidth(table);

/** The header lines right above the data at `next`: the last of the titles that have its number of cells. */
function headerAbove(titles: readonly number[], info: readonly Info[], next: readonly number[]): number[] {
  const header: number[] = [];
  for (let k = titles.length - 1; k >= 0 && header.length < MAX_HEADER_LINES; k--) {
    const title = info[titles[k]!]!;
    if (!next.some((index) => compatible(title, info[index]!))) break;
    header.unshift(titles[k]!);
  }
  return header;
}

/** Two words of the table's header in a line of words: it is a header too, though its columns may differ. */
function repeatsWords(table: Draft, record: readonly string[]): boolean {
  let shared = 0;
  for (const word of new Set(record.map(wordOf))) if (table.words.has(word)) shared++;
  return shared >= 2;
}

/**
 * Whether a title inside a table heads another one. Other columns under it say yes. With the same width and shapes there
 * it is another table only when the title repeats words of the header (its columns may stand in another order) or a gap
 * or a line of another width stands above it; then it may be one, and the doubt goes with it.
 */
function startsAnotherTable(
  table: Draft,
  header: readonly number[],
  data: number,
  cells: Cells,
  info: readonly Info[],
): "yes" | "no" | "doubtful" {
  if (table.anchors === 0) return "yes";
  const last = header.at(-1)!;
  const title = info[last]!;
  if ((cells[last]![0] ?? "").trim() === "" || title.filled * 2 < title.length) return "no";
  if (title.length !== columnsOf(table, cells)) return "yes";
  const otherShapes = cells[data]!.some((cell, column) => {
    const bit = SHAPE_BIT[valueShape(cell)];
    return bit !== 0 && ((table.seen[column] ?? 0) & bit) === 0;
  });
  if (otherShapes) return "yes";
  if (repeatsWords(table, cells[last]!)) return "doubtful";
  const columns = columnsOf(table, cells);
  for (let i = header[0]! - 1; i >= Math.max(0, header[0]! - HEADER_LOOKAHEAD); i--) {
    const before = info[i]!;
    if (before.data) break;
    if (before.filled <= 1 || before.length !== columns) return "doubtful";
  }
  return "no";
}

function addData(table: Draft, index: number, cells: Cells, info: Info, anchor: boolean): void {
  table.last = index;
  table.records++;
  if (info.filled >= 3) table.full++;
  if (anchor) table.anchors++;
  table.widths.set(info.length, (table.widths.get(info.length) ?? 0) + 1);
  cells[index]!.forEach((cell, column) => {
    table.seen[column] = (table.seen[column] ?? 0) | SHAPE_BIT[valueShape(cell)];
  });
}

function draftsOf(cells: Cells, info: Info[]): Draft[] {
  const strong = info.some((record) => record.strong);
  const isAnchor = (record: Info) => (strong ? record.strong : record.data);
  const dataRecords: number[] = [];
  info.forEach((record, index) => {
    if (record.data) dataRecords.push(index);
  });

  const drafts: Draft[] = [];
  let table: Draft | null = null;
  const close = () => {
    // Before the first table with anchors, a block without them is intro unless it has rows of a table (dates without a
    // year, amounts with a currency word): another table's anchors must not hide them. After it, a headed block is one.
    if (table && (table.anchors > 0 || table.full >= 2 || drafts.length > 0)) drafts.push(table);
    table = null;
  };
  let ahead = 0;
  let data = 0;
  for (let i = 0; i < cells.length;) {
    if (table && info[i]!.numbered && repeatsWords(table, cells[i]!)) info[i] = { ...info[i]!, title: true };
    const record = info[i]!;
    if (record.title) {
      // A run of titles and blank lines is taken whole, so a long one is not walked again from each of its lines.
      let end = i;
      const fresh: number[] = [];
      // A line of one cell between a header and its rows («Card 1234») does not part them; it parts two titles.
      let parted = false;
      for (; end < cells.length && (info[end]!.title || info[end]!.filled <= 1); end++) {
        if (info[end]!.filled === 1) parted = true;
        if (!info[end]!.title) continue;
        if (table?.keys.has(keyOf(cells[end]!))) table.headers.push(end);
        else {
          if (parted) fresh.length = 0;
          parted = false;
          fresh.push(end);
        }
      }
      while (ahead < dataRecords.length && dataRecords[ahead]! < end) ahead++;
      // Records that are neither data nor titles may be rows whose date or amount only the caller can read: they do not
      // part a header from its data, and stay in its table. The walk goes on from where the last one ended.
      data = Math.max(data, end);
      while (data < cells.length && !info[data]!.data && !info[data]!.title) data++;
      if (info[data]?.data && fresh.length > 0) {
        const header = headerAbove(fresh, info, dataRecords.slice(ahead, ahead + HEADER_LOOKAHEAD));
        if (header.length > 0) {
          const another = table ? startsAnotherTable(table, header, data, cells, info) : "yes";
          const last = info[header.at(-1)!]!;
          if (another !== "no") {
            close();
            table = draft(header, cells, header.at(-1)! + 1);
          }
          if (another === "doubtful" || (another === "no" && last.filled * 2 >= last.length)) {
            for (const record of header) table!.doubts.push({ kind: "possible-header", record });
          }
        }
      }
      i = end;
      continue;
    }
    if (record.data) {
      const anchor = isAnchor(record);
      const onlyIntro = table?.headers.length === 0 && table.anchors === 0 && table.full < 2;
      if (anchor ? !table || onlyIntro : !table && drafts.length === 0 && record.filled >= 3) {
        table = draft([], cells, i);
      }
      if (table) addData(table, i, cells, record, anchor);
    }
    i++;
  }
  close();
  // A lone dated line of another width above a headed table is a line of the intro («period», «opening»), but not under
  // an undated row: the two are a block of rows.
  return drafts.filter((found, k) => {
    const following = drafts[k + 1];
    const above = info[found.first - 1];
    const ofBlock = above?.data && above.filled >= 3 && above.length === usualWidth(found);
    return !(
      !ofBlock &&
      found.headers.length === 0 &&
      found.records === 1 &&
      following &&
      following.headers.length > 0 &&
      usualWidth(found) !== columnsOf(following, cells)
    );
  });
}

function finish(table: Draft, cells: Cells, info: readonly Info[], from: number, to: number): FoundTable {
  const columns = columnsOf(table, cells);
  let first = table.first;
  if (table.headers.length === 0) {
    // Records above the first anchor with its width are rows too: an undated one must not become intro.
    for (let i = first - 1; i >= from; i--) {
      const record = info[i]!;
      if (record.filled === 0) continue;
      if (!record.data || record.length !== columns) break;
      first = i;
    }
  }
  // Lines of text under the last row, with an empty first cell, may continue it.
  let last = table.last;
  while (last + 1 < to) {
    const record = info[last + 1]!;
    if (record.filled === 0 || record.length !== columns || (cells[last + 1]![0] ?? "").trim() !== "") break;
    last++;
  }

  // A record fits when it differs from the table only by trailing empty cells.
  const width = table.headers.length > 0 ? extentOf(cells[table.first - 1]!) : columns;
  const fits = (record: Info) => record.extent <= columns && record.length >= width;
  const shapes = Array.from({ length: columns }, () => ({
    date: 0,
    figure: 0,
    currency: 0,
    text: 0,
    empty: 0,
  }));
  const headers = new Set(table.headers);
  const doubts = [...table.doubts];
  const doubted = new Set(doubts.map(({ record }) => record));
  for (const record of table.headers) {
    if (!doubted.has(record) && cells[record]!.some((cell) => /\d/.test(cell))) {
      doubts.push({ kind: "possible-header", record });
    }
  }
  // How many records that fit have each number of cells: their missing ones are counted, never walked.
  const lengths = new Array<number>(columns + 1).fill(0);
  let otherWidth: number | null = null;
  let reported: number | null = null;
  for (let i = first; i <= last; i++) {
    const record = info[i]!;
    if (headers.has(i) || record.filled === 0) continue;
    if (fits(record)) {
      const own = Math.min(cells[i]!.length, columns);
      for (let column = 0; column < own; column++) shapes[column]![valueShape(cells[i]![column]!)]++;
      lengths[own]!++;
    }
    const other = record.data && !fits(record) ? record.length : null;
    if (other !== null && other === otherWidth && reported !== other) {
      doubts.push({ kind: "other-width-run", record: i });
      reported = other;
    }
    otherWidth = other;
  }
  for (let column = 0, short = 0; column < columns; column++) {
    short += lengths[column]!;
    shapes[column]!.empty += short;
  }
  return { headerRecords: table.headers, firstRecord: first, lastRecord: last, columns, shapes, doubts };
}

/** The tables of one list of records, in order; they never overlap. */
export function findTables(cells: Cells): FoundTable[] {
  const info = cells.map(infoOf);
  const drafts = draftsOf(cells, info);
  const found: FoundTable[] = [];
  drafts.forEach((table, k) => {
    const following = drafts[k + 1];
    const to = following ? (following.headers[0] ?? following.first) : cells.length;
    const from = found.length > 0 ? found.at(-1)!.lastRecord + 1 : 0;
    found.push(finish(table, cells, info, from, to));
  });
  return found;
}

export interface SheetTables {
  /** The records of all sheets, one sheet after another: the ledger accounts for them as one file. */
  readonly cells: Cells;
  /** The first record of each sheet. */
  readonly sheetStarts: readonly number[];
  readonly tables: readonly FoundTable[];
}

/** ENG-02 FR 7: every sheet is read by itself, so no table runs from one sheet into another. */
export function findSheetTables(sheets: readonly Cells[]): SheetTables {
  const cells: (readonly string[])[] = [];
  const sheetStarts: number[] = [];
  const tables: FoundTable[] = [];
  for (const sheet of sheets) {
    const start = cells.length;
    sheetStarts.push(start);
    for (const record of sheet) cells.push(record);
    for (const table of findTables(sheet)) {
      tables.push({
        ...table,
        headerRecords: table.headerRecords.map((index) => index + start),
        firstRecord: table.firstRecord + start,
        lastRecord: table.lastRecord + start,
        doubts: table.doubts.map(({ kind, record }) => ({ kind, record: record + start })),
      });
    }
  }
  return { cells, sheetStarts, tables };
}

/** What the caller knows about a found table once it has the roles of its columns. */
export type TableRoles = Omit<
  TableLayout,
  "headerRecords" | "doubtfulHeaders" | "firstRecord" | "lastRecord" | "columns"
>;

export const layoutOf = (table: FoundTable, roles: TableRoles): TableLayout => ({
  ...roles,
  headerRecords: new Set(table.headerRecords),
  doubtfulHeaders: new Set(
    table.doubts.filter(({ kind }) => kind === "possible-header").map(({ record }) => record),
  ),
  firstRecord: table.firstRecord,
  lastRecord: table.lastRecord,
  columns: table.columns,
});
