// Records of one delimiter (ENG-02 FR 3): quoted fields hold delimiters, doubled quotes and line breaks. A quote opens
// a field only at its start; elsewhere it is text. A quote that opens a field and finds its closing quote on a later
// line is stray, and only its own line is read, when a quote on a line in between opens another field (inside a written
// field every quote is doubled) or a line in between reads as a record. Where the opening line has too few cells to be a
// record itself, a line that only starts with a date is no record: `"Trip\n04.03.2026, Kyiv"` is one description.
// "Too few" also asks that no figure follows the quote: rows of a narrower table are short too.
// Otherwise the field is kept whole. A record that does not read as one shortly after a stray quote, or one with a
// closing quote nothing opens, may be the end of a cut field, and the records before it its inside; so may the records
// after a stray quote that left its own record short or opened its last cell. Whatever stays uncertain either way has a
// mark. Quotes and lines are looked at only forwards, each a fixed number of times, so the time grows with the size of
// the text.
import { stripInvisible } from "../text/clean.ts";
import { cellShape, unmarkedText } from "./shape.ts";
import { TABLE_LIMITS } from "../../table.ts";
import { tableRefusal, type TextRefusal } from "../text/read-text.ts";

/**
 * `stray-quote`: a quote that opens no field was read as text, on this line only; the caller can make the record
 * unrecognised. `doubtful-quote`: a multi-line quoted field was kept whole, but a line inside it may be a record; or the
 * record may be the inside or the end of a quoted field that was cut. `off-grid`: the line breaks the text columns and
 * is one cell, not cut.
 */
export type RecordMarkOfSplit = "stray-quote" | "doubtful-quote" | "off-grid";

export interface SplitRecord {
  readonly cells: readonly string[];
  /** The file line it starts on, from 1. */
  readonly line: number;
  readonly lines: number;
  readonly marks: readonly RecordMarkOfSplit[];
}

export interface Records {
  readonly records: readonly SplitRecord[];
  /** Delimiters met outside quotes, and those of them that stand inside a figure or a time. */
  readonly splits: number;
  readonly insideValue: number;
}

export interface Line {
  readonly start: number;
  /** Before the line break. */
  readonly end: number;
  /** Where the next line starts. */
  readonly next: number;
}

/** Lines of the text; CRLF, LF and CR alone each end one. */
export function linesOf(text: string): Line[] | TextRefusal {
  const lines: Line[] = [];
  const breaks = /\r\n|\n|\r/g;
  let start = 0;
  for (let found = breaks.exec(text); found; found = breaks.exec(text)) {
    if (lines.length >= TABLE_LIMITS.maxLines) return "too-many-rows";
    lines.push({ start, end: found.index, next: breaks.lastIndex });
    start = breaks.lastIndex;
  }
  if (start < text.length) lines.push({ start, end: text.length, next: text.length });
  return lines;
}

const INVISIBLE_OR_BLANK = /[ \t\u00a0\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;

const isBlankAt = (text: string, at: number, delimiter: string): boolean => {
  const char = text[at]!;
  return char !== delimiter && INVISIBLE_OR_BLANK.test(char);
};

const endsField = (text: string, at: number, delimiter: string): boolean => {
  while (at < text.length && isBlankAt(text, at, delimiter)) at++;
  const char = text[at];
  return char === undefined || char === delimiter || char === "\r" || char === "\n";
};

const quoteRun = (text: string, at: number): number => {
  let end = at;
  while (text[end] === '"') end++;
  return end - at;
};

/**
 * Finds the last quote of the first odd run after a position that `accepts` takes. Even runs are doubled quotes. The
 * positions asked for only grow, so the text is passed once and nothing is stored.
 */
function quoteFinder(text: string, accepts: (start: number, end: number) => boolean) {
  let from = 0;
  let found = -1;
  return (after: number): number => {
    while (found <= after) {
      const start = text.indexOf('"', from);
      if (start < 0) return (found = Infinity);
      from = start + quoteRun(text, start);
      if ((from - start) % 2 === 1 && accepts(start, from)) found = from - 1;
    }
    return found;
  };
}

/** Whether a field starts at the position or at the blanks before it. */
function startsField(text: string, at: number, delimiter: string): boolean {
  while (at > 0 && isBlankAt(text, at - 1, delimiter)) at--;
  const before = text[at - 1];
  return before === undefined || before === delimiter || before === "\r" || before === "\n";
}

/** The cells of one line, read as if it began inside a quoted field or not; null when wider than any table may be. */
function cellsOf(
  text: string,
  line: Line,
  delimiter: string,
  quoted: boolean,
): { cells: string[]; quoted: boolean } | null {
  const cells: string[] = [];
  let from = line.start;
  for (let i = line.start; i < line.end; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === delimiter) {
      if (cells.length >= TABLE_LIMITS.maxColumns) return null;
      cells.push(text.slice(from, i));
      from = i + 1;
    }
  }
  cells.push(text.slice(from, line.end));
  return { cells: cells.map((cell) => cell.replace(/^\s*"|"\s*$/g, "")), quoted };
}

/** The cells of one line read alone; null where its quotes do not pair or it is wider than any table may be. */
function cellsAlone(text: string, line: Line, delimiter: string): string[] | null {
  const read = cellsOf(text, line, delimiter, false);
  return read && !read.quoted ? read.cells : null;
}

/**
 * The most frequent number of cells; 0 when no line splits. Lines of descriptions (`Kyiv, Ukraine`) may outnumber the
 * rows, so rows with a date and a figure are asked first, then those with one of them. A row cut by a quoted field is
 * counted too: the line that opens the field together with the next line whose quotes do not pair.
 */
function usualWidth(text: string, lines: readonly Line[], delimiter: string): number {
  const seen = [new Map<number, number>(), new Map<number, number>(), new Map<number, number>()];
  const best = [0, 0, 0];
  const add = (cells: readonly string[], width: number): void => {
    if (width < 2) return;
    let date = 0;
    let figure = 0;
    for (const cell of cells) {
      if (date + figure === 2) break;
      if (date === 0 && isDateCell(cell)) date = 1;
      else if (figure === 0 && cellShape(cell) === "figure") figure = 1;
    }
    const rank = date + figure;
    const count = (seen[rank]!.get(width) ?? 0) + 1;
    seen[rank]!.set(width, count);
    if (count > (seen[rank]!.get(best[rank]!) ?? 0)) best[rank] = width;
  };
  let opened: string[] | null = null;
  for (const line of lines) {
    const read = cellsOf(text, line, delimiter, false);
    if (!read) continue;
    if (!read.quoted) {
      add(read.cells, read.cells.length);
      continue;
    }
    const rest = opened && cellsOf(text, line, delimiter, true);
    if (opened && rest) add([...opened, ...rest.cells], opened.length + rest.cells.length - 1);
    opened = read.cells;
  }
  return best[2] || best[1] || best[0]!;
}

/** Dates `cellShape` calls a figure or text, since only their column tells: `20260305`, `05032026`, `05/03`, `Mar 5, 2026`. */
const OTHER_DATE =
  /^(?:(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])|(?:0[1-9]|[12]\d|3[01])(?:0[1-9]|1[0-2])(?:19|20)\d{2}|\d{1,2}\/\d{1,2}|\p{L}{3,9}\.? \d{1,2},? \d{4})$/u;

export const isDateCell = (cell: string): boolean =>
  cellShape(cell) === "date" ||
  (cell.length <= MAX_HEAD && OTHER_DATE.test(unmarkedText(stripInvisible(cell).trim())));

/** Whether the line's first cell is a date and a delimiter follows it, however its quotes stand. */
function startsWithDate(text: string, line: Line, delimiter: string): boolean {
  const head = text.slice(line.start, Math.min(line.end, line.start + MAX_HEAD));
  const end = head.indexOf(delimiter);
  return end >= 0 && isDateCell(head.slice(0, end));
}

/** Whether the cells are of the usual number, with a figure and either a date or an empty cell. */
function readsAsOperation(cells: readonly string[], width: number): boolean {
  if (cells.length < 2 || cells.length !== width) return false;
  const shapes = cells.map((cell) => (isDateCell(cell) ? "date" : cellShape(cell)));
  return shapes.includes("figure") && shapes.some((s) => s === "date" || s === "empty");
}

/**
 * Whether a line swallowed by a quoted field reads as a record by itself: it starts with a date cell and has a figure or
 * the usual number of cells (`04.03.2026, Kyiv"` has neither), or its quotes pair and it has the usual number of cells
 * with a figure and either a date or an empty cell.
 */
function readsAsRecord(text: string, line: Line, delimiter: string, width: number): boolean {
  if (
    startsWithDate(text, line, delimiter) &&
    (rawWidth(text, line.start, line.end, delimiter) >= width ||
      valuesIn(text, line.start, line.end, delimiter).has("figure"))
  ) {
    return true;
  }
  return readsAsFullRecord(text, line, delimiter, width);
}

/**
 * A stricter `readsAsRecord`: a date at the start is not enough, the line has the usual cells or a figure too. The second
 * is a row without its last cells, or one of a narrower table below a wide one.
 */
function readsAsFullRecord(text: string, line: Line, delimiter: string, width: number): boolean {
  const read = cellsOf(text, line, delimiter, false);
  if (!read) return false;
  if (!read.quoted && readsAsOperation(read.cells, width)) return true;
  // Where the quotes do not pair, the cells before the odd one still tell: `04.03.2026;-7,00;Pipe 12"`.
  return startsWithDate(text, line, delimiter) && read.cells.slice(1).some((c) => cellShape(c) === "figure");
}

/**
 * Whether a line kept inside a quoted field may be a record all the same: its quotes do not pair, it has the usual number
 * of cells, or one of its cells is a date or a figure.
 */
function mayBeRecord(text: string, line: Line, delimiter: string, width: number): boolean {
  const cells = cellsAlone(text, line, delimiter);
  if (!cells) return true;
  if (cells.length < 2) return false;
  return cells.length === width || cells.map(cellShape).some((s) => s === "date" || s === "figure");
}

/** How many records back a cut field is looked for: no description has more lines. */
const MAX_FIELD_RECORDS = 20;

/** Whether the cell, read as text, ends with a quote that nothing in it opens. */
function endsCutField(cell: string): boolean {
  if (!cell.includes('"')) return false;
  if (!stripInvisible(cell.slice(-MAX_HEAD)).trimEnd().endsWith('"')) return false;
  let odd = false;
  for (let i = cell.indexOf('"'); i >= 0; i = cell.indexOf('"', i + 1)) odd = !odd;
  return odd;
}

/** Whether the record may be a piece of a cut field: it is not blank and does not read as a record. */
const isPiece = ({ cells }: SplitRecord, width: number): boolean =>
  cells.some((cell) => cell.trim() !== "") &&
  !(cells.length > 1 && isDateCell(cells[0]!)) &&
  !readsAsOperation(cells, width);

/** Marks the records from the position to the last one, those without a mark. */
function markFrom(records: SplitRecord[], from: number): void {
  for (let i = Math.max(from, 0); i < records.length; i++) {
    if (records[i]!.marks.length === 0) records[i] = { ...records[i]!, marks: ["doubtful-quote"] };
  }
}

/**
 * Where the field may start whose closing quote, with no opening one, ends a cell of the last record; -1 where the quote
 * reads as text (`Pipe 12"`). A field that is not the last column leaves a first piece with another number of cells; the
 * one furthest back is taken, since the text may hold lines like it. In the last column the first piece is a full record.
 */
function cutFieldStart(
  records: readonly SplitRecord[],
  width: number,
  /** Where the search may begin: lines above the header are no pieces. */
  from: number,
  inLast: boolean,
  /** Whether the record at this place is a piece; asked again for the records before every such quote. */
  pieceAt: (index: number) => boolean,
): number {
  const last = records.length - 1;
  const piece = pieceAt(last);
  const furthest = Math.max(last - MAX_FIELD_RECORDS, from);
  if (inLast && (piece || readsAsOperation(records[last]!.cells, width))) return furthest;
  for (let i = furthest; i < last; i++) {
    const { cells } = records[i]!;
    if (pieceAt(i) || (cells.length !== width && cells.some((cell) => cell.trim() !== ""))) return i;
  }
  return piece ? furthest : -1;
}

/** How many cells the part of a line has when its quotes are text; counted up to the ceiling. */
function rawWidth(text: string, from: number, end: number, delimiter: string): number {
  let width = 1;
  for (let i = from; i < end && width <= TABLE_LIMITS.maxColumns; i++) if (text[i] === delimiter) width++;
  return width;
}

/** A cell that starts as a figure, also one with a unit `cellShape` does not know: `105,50 грн.`. */
const STARTS_AS_FIGURE = /^[(+\-−]?\s?\d/;

/**
 * The dates and figures among the pieces of a part of the text between delimiters and line breaks, without quotes. A date
 * may hold the delimiter itself: `"Mar 5, 2026"` in a comma file is two pieces.
 */
function valuesIn(text: string, from: number, end: number, delimiter: string): Set<"date" | "figure"> {
  const found = new Set<"date" | "figure">();
  let before = "";
  for (let i = from; i <= end && found.size < 2; i++) {
    if (i < end && text[i] !== delimiter && text[i] !== "\n" && text[i] !== "\r") continue;
    const cell = i - from > MAX_HEAD ? "" : text.slice(from, i).replaceAll('"', "");
    if (isDateCell(cell) || (before !== "" && isDateCell(before + cell))) found.add("date");
    else if (cellShape(cell) === "figure" || STARTS_AS_FIGURE.test(cell.trimStart())) found.add("figure");
    before = i < end && text[i] === delimiter && cell !== "" ? cell + delimiter : "";
    from = i + 1;
  }
  return found;
}

/**
 * Whether a quoted field may be the end of one record and the start of another, the second with an inch mark or the
 * like. Such a field holds the rest of the first record and the beginning of the second: together every column but its
 * own, so also the date, whatever the order and the number of columns. Records without a date are known by a figure,
 * and only where both would be full.
 */
function mayJoinTwo(
  text: string,
  field: { open: number; close: number; first: Line; last: Line; cellsBefore: number },
  delimiter: string,
  width: number,
): boolean {
  const { open, close, first, last, cellsBefore } = field;
  // Only the field is searched: a search of the whole text would pass the rest of the file once for every field.
  if (!text.slice(open, close).includes(delimiter)) return false;
  const inside = valuesIn(text, open, close, delimiter);
  if (inside.has("date")) return true;
  if (width < 2 || cellsBefore + rawWidth(text, open, first.end, delimiter) < width) return false;
  // The last line may be full, or open another field that runs on.
  if (
    rawWidth(text, last.start, last.end, delimiter) < width &&
    quotesAfter(text, last, close, delimiter) !== "open"
  ) {
    return false;
  }
  return inside.size > 0;
}

/** The place of the first date among the pieces of a line between delimiters, without quotes; -1 when it has none. */
function datePlace(text: string, line: Line, delimiter: string): number {
  let from = line.start;
  let before = "";
  for (let i = from, place = 0; i <= line.end && place <= TABLE_LIMITS.maxColumns; i++) {
    if (i < line.end && text[i] !== delimiter) continue;
    const cell = i - from > MAX_HEAD ? "" : text.slice(from, i).replaceAll('"', "");
    if (isDateCell(cell)) return place;
    if (before !== "" && isDateCell(before + cell)) return place - 1;
    before = cell === "" ? "" : cell + delimiter;
    from = i + 1;
    place++;
  }
  return -1;
}

/**
 * Whether two lines of one record hold a date and a figure each, or a date in the same place, whatever the form of the
 * amounts: the fields between them may join two records.
 */
function holdsTwoOperations(text: string, lines: readonly Line[], delimiter: string): boolean {
  let full = 0;
  const places = new Set<number>();
  for (const line of lines) {
    const place = datePlace(text, line, delimiter);
    if (place < 0) continue;
    if (places.has(place)) return true;
    places.add(place);
    if (valuesIn(text, line.start, line.end, delimiter).size === 2 && ++full === 2) return true;
  }
  return false;
}

/**
 * Whether two lines of a record are as wide as the usual row or as a whole line before or after it, their quotes read as
 * text: each may be a record of its own, its dates in a form not known here, or in another place after a delimiter in a
 * cell or in another table. One known date tells that the record is one.
 */
function holdsTwoFullLines(
  text: string,
  lines: readonly Line[],
  { first, next }: { first: number; next: number },
  delimiter: string,
  width: number,
): boolean {
  if (lines.slice(first, next).filter((line) => datePlace(text, line, delimiter) >= 0).length === 1)
    return false;
  const widthOf = ({ start, end }: Line): number => rawWidth(text, start, end, delimiter);
  const whole = [lines[first - 1], lines[next]].filter((line) => line && cellsAlone(text, line, delimiter));
  const expected = new Set([width, ...whole.map((line) => widthOf(line!))].filter((cells) => cells > 1));
  let full = 0;
  return lines.slice(first, next).some((line) => expected.has(widthOf(line)) && ++full === 2);
}

/** The quotes of a line after a closing one: they pair, or the last of them opens a field that runs on, or is stray. */
function quotesAfter(text: string, line: Line, close: number, delimiter: string): "pair" | "open" | "stray" {
  let count = 0;
  let last = close;
  for (let i = close + 1; i < line.end; i++) {
    if (text[i] !== '"') continue;
    count++;
    last = i;
  }
  if (count % 2 === 0) return "pair";
  return startsField(text, last, delimiter) ? "open" : "stray";
}

/** Whether the quote may close a field opened on an earlier line: it closes none of its own, and the rest reads on. */
function mayCloseEarlier(text: string, line: Line, close: number, delimiter: string): boolean {
  // The closing quote may be the end of a run (`""Rose"""`) and the last quote of the text: then there is no next one.
  for (let i = text.indexOf('"', line.start); i >= 0 && i < close; i = text.indexOf('"', i)) {
    const run = quoteRun(text, i);
    if (run % 2 === 1 && i + run <= close && startsField(text, i, delimiter)) return false;
    i += run;
  }
  return quotesAfter(text, line, close, delimiter) !== "stray";
}

export function splitByDelimiter(
  text: string,
  lines: readonly Line[],
  delimiter: string,
  /** The first line is the `sep=` line and stays one cell. */
  stated: boolean,
): Records | TextRefusal {
  const records: SplitRecord[] = [];
  let rows = 0;
  let cells = 0;
  let splits = 0;
  let insideValue = 0;
  const closerAfter = quoteFinder(text, (_, end) => endsField(text, end, delimiter));
  const openerAfter = quoteFinder(text, (start) => startsField(text, start, delimiter));
  let width: number | null = null;
  /** The line `opensShort` was last asked about, and its answer: many stray quotes may stand on one long line. */
  let measured = -1;
  let isShort = false;
  /** Up to this line the records may be the inside of a quoted field that was read as opened by a stray quote. */
  let doubtfulTo = -1;
  /** The last closing quote `mayCloseEarlier` was asked about: many stray quotes may meet the same one on a long line. */
  let asked = -1;
  /** The last record with a stray quote. */
  let lastStray = -Infinity;
  // The last record whose last cell opens a field that finds no end.
  let lastOpen = -1;
  /** The record that a stray quote left short, while the end of its field is not found. */
  let short = -1;
  /** The first record with the usual number of cells, or how far it was looked for. */
  let table = 0;
  /** The record `piecesFrom` was found for: a wide first row is read once, not for every quote. */
  let headed = -1;
  let piecesFrom = 0;
  const pieces: boolean[] = [];
  const pieceAt = (index: number): boolean =>
    (pieces[index] ??= isPiece(records[index]!, (width ??= usualWidth(text, lines, delimiter))));

  let at = 0;
  let line = 0;
  if (stated && lines.length > 0) {
    records.push({ cells: [text.slice(0, lines[0]!.end)], line: 1, lines: 1, marks: [] });
    rows = cells = 1;
    at = lines[0]!.next;
    line = 1;
  }

  /** Finds the first line after a position that `reads` takes; the positions only grow, so each line is read once. */
  const lineFinder = (reads: typeof readsAsRecord) => {
    let found = -1;
    return (after: number): number => {
      width ??= usualWidth(text, lines, delimiter);
      if (found <= after) {
        found = after + 1;
        while (found < lines.length && !reads(text, lines[found]!, delimiter, width)) found++;
      }
      return found;
    };
  };
  const nextRecordLine = lineFinder(readsAsRecord);
  const nextFullRecordLine = lineFinder(readsAsFullRecord);

  /** Whether the record has too few cells, and no figure after the quote, when it ends with this line. */
  const opensShort = (open: number, cellsBefore: number): boolean => {
    if (measured !== line) {
      width ??= usualWidth(text, lines, delimiter);
      measured = line;
      const { end } = lines[line]!;
      isShort =
        cellsBefore + rawWidth(text, open, end, delimiter) < width &&
        !valuesIn(text, open, end, delimiter).has("figure");
    }
    return isShort;
  };

  while (at < text.length) {
    const row: string[] = [];
    const marks = new Set<RecordMarkOfSplit>(line <= doubtfulTo ? ["doubtful-quote"] : []);
    const first = line;
    /** The last cell that ends with a quote nothing opens. */
    let cut = -1;
    /** The last cell that a stray quote opens. */
    let opened = -1;
    let ended = false;
    while (!ended) {
      let open = at;
      while (open < text.length && isBlankAt(text, open, delimiter)) open++;
      let value: string | null = null;
      if (text[open] === '"') {
        const run = quoteRun(text, open);
        const closed = run % 2 === 0 && endsField(text, open + run, delimiter);
        let close = closed ? open + run - 1 : closerAfter(open + run - 1);
        const last = close === Infinity ? line : lineAt(lines, close, line);
        if (last > line) {
          const next = opensShort(open, row.length) ? nextFullRecordLine : nextRecordLine;
          if (openerAfter(lines[line]!.end) < close || next(line) <= last) {
            // The field may be real all the same, with such lines in it.
            if (last > doubtfulTo && close !== asked) {
              asked = close;
              if (mayCloseEarlier(text, lines[last]!, close, delimiter)) doubtfulTo = last;
            }
            close = Infinity;
          }
        }
        if (close === Infinity) {
          marks.add("stray-quote");
          opened = row.length;
        } else {
          // Unquoting halves a value at most: a longer one is refused before it takes memory (ENG-02 FR 3).
          if (close - open - 1 > 2 * TABLE_LIMITS.maxCellChars) return "cell-too-long";
          value = text.slice(open + 1, close).replaceAll('""', '"');
          if (last > line) {
            width ??= usualWidth(text, lines, delimiter);
            const field = { open, close, first: lines[line]!, last: lines[last]!, cellsBefore: row.length };
            let doubtful = mayJoinTwo(text, field, delimiter, width);
            for (let i = line + 1; i < last && !doubtful; i++) {
              doubtful = mayBeRecord(text, lines[i]!, delimiter, width);
            }
            if (doubtful) marks.add("doubtful-quote");
          }
          line = last;
          at = close + 1;
          while (at < text.length && isBlankAt(text, at, delimiter)) at++;
        }
      }
      let end = at;
      if (value === null) {
        while (end < text.length && text[end] !== delimiter && text[end] !== "\n" && text[end] !== "\r")
          end++;
        value = text.slice(at, end);
        if (endsCutField(value)) cut = row.length;
      }
      row.push(value);
      if (tableRefusal({ rows: 0, columns: row.length, cells: ++cells })) {
        return row.length > TABLE_LIMITS.maxColumns ? "too-many-columns" : "too-many-cells";
      }
      if (text[end] === delimiter) {
        splits++;
        if (isInsideValue(text, end, delimiter)) insideValue++;
        at = end + 1;
      } else {
        at = lines[line]!.next;
        ended = true;
      }
    }
    line++;
    if (
      line - first > 1 &&
      marks.size === 0 &&
      (holdsTwoOperations(text, lines.slice(first, line), delimiter) ||
        holdsTwoFullLines(
          text,
          lines,
          { first, next: line },
          delimiter,
          (width ??= usualWidth(text, lines, delimiter)),
        ))
    ) {
      marks.add("doubtful-quote");
    }
    if (row.some((cell) => cell.trim() !== "")) rows++;
    const refusal = tableRefusal({ rows, columns: row.length, cells });
    if (refusal) return refusal;
    records.push({ cells: row, line: first + 1, lines: line - first, marks: [...marks] });
    const here = records.length - 1;
    const strayed = here - lastStray <= MAX_FIELD_RECORDS;
    const stray = marks.has("stray-quote");
    if (cut >= 0 || strayed || stray) {
      width ??= usualWidth(text, lines, delimiter);
      const piece = pieceAt(here);
      if (cut >= 0) {
        while (table < here && records[table]!.cells.length !== width) table++;
        if (headed !== table) {
          headed = table;
          // Where the table has no header, the lines before its first operation may be pieces.
          piecesFrom = readsAsOperation(records[table]!.cells, width) ? 0 : table + 1;
        }
        const from = cutFieldStart(records, width, piecesFrom, cut === row.length - 1, pieceAt);
        if (from >= 0) markFrom(records, from);
      }
      if (piece && strayed) {
        markFrom(records, short >= 0 ? short : lastStray);
        // Together with the short record it makes a full one: the end of the field.
        if (short >= 0 && records[short]!.cells.length + row.length > width) short = -1;
      }
      // No end is found: any record after the short one may be a line of the field, or its end.
      if (short >= 0 && here - short >= MAX_FIELD_RECORDS) {
        markFrom(records, short);
        short = -1;
      }
      // The record is not short: the field is in the last column, or its first line holds delimiters. Nothing shows where
      // the field ends.
      if (lastOpen >= 0 && here - lastOpen <= MAX_FIELD_RECORDS) markFrom(records, here);
      // Up to `doubtfulTo` the end is known.
      if (stray && row.length < width && line > doubtfulTo) {
        // The end of the field before was not found: the records up to here may be its lines.
        if (short >= 0) markFrom(records, short);
        short = here;
      }
      if (stray && row.length >= width && line > doubtfulTo) {
        if (opened >= width - 1 || !readsAsOperation(row, width)) lastOpen = here;
      }
    }
    if (stray) lastStray = here;
  }
  if (short >= 0) markFrom(records, short);
  return { records, splits, insideValue };
}

/** The line that holds the position, from the line `low` on: a binary search, so a far closer costs no walk. */
function lineAt(lines: readonly Line[], at: number, low: number): number {
  let high = lines.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (lines[middle]!.next <= at) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** How far a line's first cell is looked for. */
const MAX_HEAD = 80;

const isDigit = (char: string | undefined): boolean => char !== undefined && char >= "0" && char <= "9";

/** A decimal comma (`-45,10`) or the colon of a time (`12:30`). */
export function isInsideValue(text: string, at: number, delimiter: string): boolean {
  if (delimiter !== "," && delimiter !== ":") return false;
  if (!isDigit(text[at - 1]) || !isDigit(text[at + 1])) return false;
  if (delimiter === ":") return isDigit(text[at + 2]) && !isDigit(text[at + 3]);
  return !isDigit(text[at + 2]) || !isDigit(text[at + 3]);
}
