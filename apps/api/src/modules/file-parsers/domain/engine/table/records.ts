// Records of one delimiter (ENG-02 FR 3): quoted fields hold delimiters, doubled quotes and line breaks. A quote opens
// a field only at its start; elsewhere it is text. One pass over the text: the closing quotes are found once, and the
// lines inside a quoted field are looked at only forwards.
import { cellShape } from "./shape.ts";
import { TABLE_LIMITS } from "../../table.ts";
import { tableRefusal, type TextRefusal } from "../text/read-text.ts";

/**
 * `stray-quote`: a quote that opens no field was read as text, on this line only; the caller can make the record
 * unrecognised. `doubtful-quote`: a multi-line quoted field was kept whole, but a line inside it may be a record; or the
 * record stands between a stray quote and a quote that may close it after all. `off-grid`: the line breaks the text columns and is one cell, not cut.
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

/** Every quote that can close a field: the last of an odd run of quotes followed by the delimiter or a line end. */
function closersOf(text: string, delimiter: string): number[] {
  const closers: number[] = [];
  for (let at = text.indexOf('"'); at >= 0;) {
    const run = quoteRun(text, at);
    if (run % 2 === 1 && endsField(text, at + run, delimiter)) closers.push(at + run - 1);
    at = text.indexOf('"', at + run);
  }
  return closers;
}

/** The cells of one line read alone; null where its quotes do not pair. */
function cellsAlone(text: string, line: Line, delimiter: string): string[] | null {
  const cells: string[] = [];
  let quoted = false;
  let from = line.start;
  for (let i = line.start; i < line.end; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === delimiter) {
      cells.push(text.slice(from, i));
      from = i + 1;
    }
  }
  cells.push(text.slice(from, line.end));
  return quoted ? null : cells.map((cell) => cell.replace(/^\s*"|"\s*$/g, ""));
}

/** The most frequent number of cells among the lines that split; 0 when none does. */
function usualWidth(text: string, lines: readonly Line[], delimiter: string): number {
  const seen = new Map<number, number>();
  let best = 0;
  for (const line of lines) {
    const width = cellsAlone(text, line, delimiter)?.length ?? 0;
    if (width < 2) continue;
    const count = (seen.get(width) ?? 0) + 1;
    seen.set(width, count);
    if (count > (seen.get(best) ?? 0)) best = width;
  }
  return best;
}

/** Whether the line's first cell is a date and a delimiter follows it, however its quotes stand. */
function startsWithDate(text: string, line: Line, delimiter: string): boolean {
  const head = text.slice(line.start, Math.min(line.end, line.start + MAX_HEAD));
  const end = head.indexOf(delimiter);
  return end >= 0 && cellShape(head.slice(0, end)) === "date";
}

/**
 * Whether a line swallowed by a quoted field reads as a record by itself: it starts with a date cell, or its quotes pair
 * and it has the usual number of cells with a figure and either a date or an empty cell.
 */
function readsAsRecord(text: string, line: Line, delimiter: string, width: number): boolean {
  if (startsWithDate(text, line, delimiter)) return true;
  const cells = cellsAlone(text, line, delimiter);
  if (!cells || cells.length < 2 || cells.length !== width) return false;
  const shapes = cells.map(cellShape);
  return shapes.includes("figure") && shapes.some((s) => s === "date" || s === "empty");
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
  let closers: number[] | null = null;
  let closer = 0;
  let width: number | null = null;
  /** The first line that reads as a record at or after the last one asked for. */
  let recordLine = -1;
  let checkedTo = 0;
  /** Up to this line the records may be the inside of a quoted field that was read as opened by a stray quote. */
  let doubtfulTo = -1;

  let at = 0;
  let line = 0;
  if (stated && lines.length > 0) {
    records.push({ cells: [text.slice(0, lines[0]!.end)], line: 1, lines: 1, marks: [] });
    rows = cells = 1;
    at = lines[0]!.next;
    line = 1;
  }

  const nextRecordLine = (after: number): number => {
    width ??= usualWidth(text, lines, delimiter);
    if (recordLine <= after) {
      let i = Math.max(checkedTo, after + 1);
      while (i < lines.length && !readsAsRecord(text, lines[i]!, delimiter, width)) i++;
      recordLine = i;
      checkedTo = i;
    }
    return recordLine;
  };

  while (at < text.length) {
    const row: string[] = [];
    const marks = new Set<RecordMarkOfSplit>(line <= doubtfulTo ? ["doubtful-quote"] : []);
    const first = line;
    let ended = false;
    while (!ended) {
      let open = at;
      while (open < text.length && isBlankAt(text, open, delimiter)) open++;
      let value: string | null = null;
      if (text[open] === '"') {
        const run = quoteRun(text, open);
        let close: number;
        if ((run - 1) % 2 === 1 && endsField(text, open + run, delimiter)) close = open + run - 1;
        else {
          closers ??= closersOf(text, delimiter);
          while (closer < closers.length && closers[closer]! <= open + run - 1) closer++;
          close = closers[closer] ?? -1;
        }
        const last = close < 0 ? line : lineAt(lines, close, line);
        // A field that swallows lines reading as records was opened by a stray quote.
        if (close >= 0 && last > line && nextRecordLine(line) <= last) {
          // Unless the closing quote pairs on its own line, the field may still be a description with such lines in it.
          if (last > doubtfulTo && !cellsAlone(text, lines[last]!, delimiter)) doubtfulTo = last;
          close = -1;
        }
        if (close < 0) marks.add("stray-quote");
        else {
          value = text.slice(open + 1, close).replaceAll('""', '"');
          if (last > line) width ??= usualWidth(text, lines, delimiter);
          for (let i = line + 1; i <= last; i++) {
            // The last line holds the closing quote, so there an unpaired quote is as it should be.
            if (i === last && !cellsAlone(text, lines[i]!, delimiter)) continue;
            if (mayBeRecord(text, lines[i]!, delimiter, width!)) marks.add("doubtful-quote");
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
    if (row.some((cell) => cell.trim() !== "")) rows++;
    const refusal = tableRefusal({ rows, columns: row.length, cells });
    if (refusal) return refusal;
    records.push({ cells: row, line: first + 1, lines: line - first, marks: [...marks] });
  }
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
function isInsideValue(text: string, at: number, delimiter: string): boolean {
  if (delimiter !== "," && delimiter !== ":") return false;
  if (!isDigit(text[at - 1]) || !isDigit(text[at + 1])) return false;
  if (delimiter === ":") return isDigit(text[at + 2]) && !isDigit(text[at + 3]);
  return !isDigit(text[at + 2]) || !isDigit(text[at + 3]);
}
