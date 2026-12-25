// Text columns aligned by spaces (ENG-02 FR 1). The boundaries are the positions blank in nearly all data lines; a line
// is cut at them only when every one of its words stands in one column and two columns stay visibly apart. Otherwise the
// whole line is one cell with a mark. A line pushed right by a long text is marked when its last figure ends past the
// table; when over 5 % of the lines are pushed so, their figures still may stand under the next column.
import { TABLE_LIMITS } from "../../table.ts";
import { tableRefusal, type TextRefusal } from "../text/read-text.ts";
import type { Line, Records, SplitRecord } from "./records.ts";
import { cellShape, MAX_SHAPED_CHARS } from "./shape.ts";

/** The narrowest run of blank positions that separates two columns, in a boundary and in a single line. */
export const MIN_COLUMN_GAP = 2;
/** A boundary position may hold text in this share of the data lines, rounded up, when there are five or more. */
export const GAP_TOLERANCE = 0.05;
const MIN_LINES_FOR_TOLERANCE = 5;

interface Word {
  readonly from: number;
  readonly to: number;
}

/** One word at a time: a line of 100 MiB may hold tens of millions. */
function* wordsOf(line: string): Generator<Word> {
  for (const m of line.matchAll(/[^ ]+/g)) yield { from: m.index, to: m.index + m[0].length };
}

/** A data line has a run of two or more spaces and a word that looks like a date or a figure. */
function isData(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("  ")) return false;
  for (const { from, to } of wordsOf(trimmed)) {
    const shape = cellShape(trimmed.slice(from, to));
    if (shape === "date" || shape === "figure") return true;
  }
  return false;
}

/** One number with its thousands apart by spaces: the blank inside it separates no columns. */
const GROUPED = /^[(+\-−]?\d{1,3}(?: \d{3})+(?:[.,]\d+)?[)\-−]?$/;

/**
 * Cuts a core at a narrower blank when some lines hold only a figure before it and others only a figure after it: a full
 * credit column leaves one space after the debit, and one cell for both would lose which of them the figure is.
 */
function apart(data: readonly string[], cores: readonly Word[], isBlank: (at: number) => boolean): Word[] {
  const firstEnd = cores.map(() => Infinity);
  const lastStart = cores.map(() => -1);
  const grouped = new Set<number>();
  for (const line of data) {
    let core = 0;
    let from = -1;
    let to = -1;
    const close = (): void => {
      if (from < 0 || to - from > MAX_SHAPED_CHARS) return;
      const content = line.slice(from, to);
      if (cellShape(content) !== "figure") return;
      firstEnd[core] = Math.min(firstEnd[core]!, to);
      lastStart[core] = Math.max(lastStart[core]!, from);
      if (!GROUPED.test(content)) return;
      for (let i = from; i < to; i++) if (line[i] === " ") grouped.add(i);
    };
    for (const word of wordsOf(line)) {
      if (core < cores.length && cores[core]!.to <= word.from) {
        close();
        from = -1;
        while (core < cores.length && cores[core]!.to <= word.from) core++;
      }
      if (core === cores.length) break;
      if (from < 0) from = word.from;
      to = word.to;
    }
    if (core < cores.length) close();
  }
  return cores.flatMap((core, c) => {
    const parts: Word[] = [];
    let from = core.from;
    for (let i = Math.max(firstEnd[c]!, core.from + 1); i < Math.min(lastStart[c]!, core.to); i++) {
      if (!isBlank(i) || grouped.has(i)) continue;
      parts.push({ from, to: i });
      from = i + 1;
    }
    return [...parts, { from, to: core.to }];
  });
}

/** The columns' cores: runs of positions used by the data, apart by at least the gap; null when there are too many. */
function coresOf(data: readonly string[]): Word[] | null {
  let length = 0;
  for (const line of data) length = Math.max(length, line.length);
  const used = new Uint32Array(length);
  for (const line of data) {
    for (let i = 0; i < line.length; i++) if (line[i] !== " ") used[i]!++;
  }
  const allowed = data.length >= MIN_LINES_FOR_TOLERANCE ? Math.ceil(data.length * GAP_TOLERANCE) : 0;
  const cores: { from: number; to: number }[] = [];
  for (let i = 0; i < length; i++) {
    if (used[i]! <= allowed) continue;
    const last = cores.at(-1);
    if (last && i - last.to < MIN_COLUMN_GAP) last.to = i + 1;
    else if (cores.length === TABLE_LIMITS.maxColumns) return null;
    else cores.push({ from: i, to: i + 1 });
  }
  return apart(data, cores, (at) => used[at]! <= allowed);
}

/** The cells of a line, or null where it breaks the boundaries. */
function cut(line: string, cores: readonly Word[]): string[] | null {
  const spans: ({ from: number; to: number } | null)[] = cores.map(() => null);
  let core = 0;
  let previous: { column: number; to: number } | null = null;
  for (const word of wordsOf(line)) {
    while (core < cores.length && cores[core]!.to <= word.from) core++;
    const inside = core < cores.length && cores[core]!.from < word.to;
    if (!inside || (core + 1 < cores.length && cores[core + 1]!.from < word.to)) return null;
    if (previous && previous.column !== core && word.from - previous.to < MIN_COLUMN_GAP) return null;
    previous = { column: core, to: word.to };
    const span = spans[core];
    if (span) span.to = word.to;
    else spans[core] = { from: word.from, to: word.to };
  }
  // A long text pushed the line right: its figures may stand under the next column. A figure that starts where its column
  // does is only longer than the others of a column aligned to the left.
  const last = previous && spans[previous.column];
  if (last && last.to > cores.at(-1)!.to && last.from > cores.at(-1)!.from) {
    if (cellShape(line.slice(last.from, last.to)) === "figure") return null;
  }
  return spans.map((span) => (span ? line.slice(span.from, span.to) : ""));
}

/** Null when the text has no two columns. */
export function splitByColumns(text: string, lines: readonly Line[]): Records | TextRefusal | null {
  const texts = lines.map(({ start, end }) => text.slice(start, end));
  const data = texts.filter(isData);
  if (data.length < 2) return null;
  const cores = coresOf(data);
  if (cores && cores.length < 2) return null;
  if (!cores || cores.length > TABLE_LIMITS.maxColumns) return "too-many-columns";
  const records: SplitRecord[] = [];
  let rows = 0;
  let cells = 0;
  let splits = 0;
  for (const [i, line] of texts.entries()) {
    const found = line.trim() === "" ? [""] : cut(line, cores);
    const row = found ?? [line.trim()];
    if (line.trim() !== "") rows++;
    cells += row.length;
    const refusal = tableRefusal({ rows, columns: row.length, cells });
    if (refusal) return refusal;
    splits += row.length - 1;
    records.push({ cells: row, line: i + 1, lines: 1, marks: found ? [] : ["off-grid"] });
  }
  return { records, splits, insideValue: 0 };
}
