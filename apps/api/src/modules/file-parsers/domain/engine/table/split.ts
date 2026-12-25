// The ways to split a file's text into records (ENG-02 FR 1, FR 3), best first. Nothing is chosen here: every plausible
// reading is returned, and choosing between readings with other operations is the card's open field (FR 2).
import { TABLE_LIMITS } from "../../table.ts";
import { stripInvisible } from "../text/clean.ts";
import type { TextRefusal } from "../text/read-text.ts";
import { splitByColumns } from "./columns.ts";
import {
  isInsideValue,
  linesOf,
  splitByDelimiter,
  type Line,
  type Records,
  type SplitRecord,
} from "./records.ts";
import { cellShape } from "./shape.ts";

export const TABLE_DELIMITERS = [",", ";", "\t", "|", ":"] as const;

/*
 * A reading is plausible when, among the records it splits (two cells or more): the most frequent width holds at least
 * MIN_SAME_WIDTH of them; at least MIN_SPLIT_RECORDS of the non-empty records are split; at least MIN_TYPED_CELLS of
 * their cells look like a date, a figure, a currency code or nothing, or (a table of many texts) MIN_EVEN_WIDTH of them
 * share a width of three or more and one column is a date or a figure in MIN_TYPED_COLUMN of them; and its delimiter
 * does not mostly stand inside figures or times while another reading passes: for the colon any such, for the comma one
 * with no smaller typed share.
 * A reading that fails is plausible all the same when every one that passes was cut out of its rows: see `isCutBy`.
 * The delimiter of a `sep=` line is always plausible; it excludes the others only when it meets the rest itself.
 */
export const MIN_SAME_WIDTH = 0.4;
export const MIN_SPLIT_RECORDS = 0.3;
export const MIN_TYPED_CELLS = 0.2;
export const MIN_EVEN_WIDTH = 0.9;
export const MIN_TYPED_COLUMN = 0.5;
export const MAX_INSIDE_VALUE = 0.5;

export interface Share {
  readonly of: number;
  readonly count: number;
}

export interface SplitCandidate {
  /** Null: text columns aligned by spaces. */
  readonly delimiter: string | null;
  /** The file's `sep=` line states it. */
  readonly stated: boolean;
  readonly records: readonly SplitRecord[];
  /** Split records of the most frequent width, among all split ones: it only orders. */
  readonly sameWidth: Share;
  /** Cells of the split records with a recognised shape. */
  readonly typed: Share;
  readonly plausible: boolean;
}

export type TableSplit =
  | {
      readonly kind: "split";
      /** The plausible readings, best first; when none is, every reading that splits anything. */
      readonly candidates: readonly SplitCandidate[];
      /** Exactly one reading is plausible. */
      readonly onlyOnePlausible: boolean;
    }
  | { readonly kind: "refused"; readonly reason: TextRefusal };

interface Measured extends Omit<SplitCandidate, "plausible"> {
  /** It meets the first three conditions. */
  readonly holds: boolean;
  readonly passes: boolean;
  readonly insideValues: boolean;
  /** Records of three cells or more with a date or a figure, whatever their widths. */
  readonly rows: number;
}

const ratio = ({ count, of }: Share): number => (of === 0 ? 0 : count / of);

function measure(delimiter: string | null, stated: boolean, found: Records): Measured | null {
  const widths = new Map<number, number>();
  let filled = 0;
  let split = 0;
  let cells = 0;
  let typed = 0;
  let rows = 0;
  /** Dates and figures by the place of their cell. */
  const values: number[] = [];
  for (const record of found.records) {
    if (record.cells.every((cell) => cell.trim() === "")) continue;
    filled++;
    if (record.cells.length < 2) continue;
    split++;
    widths.set(record.cells.length, (widths.get(record.cells.length) ?? 0) + 1);
    cells += record.cells.length;
    let valued = false;
    for (const [column, cell] of record.cells.entries()) {
      const shape = cellShape(cell);
      if (shape !== "text") typed++;
      if (shape !== "date" && shape !== "figure") continue;
      values[column] = (values[column] ?? 0) + 1;
      valued = true;
    }
    if (valued && record.cells.length >= 3) rows++;
  }
  if (split === 0) return null;
  let same = 0;
  let width = 0;
  for (const [cellsInRecord, count] of widths) {
    if (count > same) [same, width] = [count, cellsInRecord];
  }
  const sameWidth = { count: same, of: split };
  const share = { count: typed, of: cells };
  const manyTexts =
    width >= 3 &&
    ratio(sameWidth) >= MIN_EVEN_WIDTH &&
    values.some((count) => count >= split * MIN_TYPED_COLUMN);
  const holds =
    ratio(sameWidth) >= MIN_SAME_WIDTH &&
    split >= filled * MIN_SPLIT_RECORDS &&
    (ratio(share) >= MIN_TYPED_CELLS || manyTexts);
  return {
    delimiter,
    stated,
    records: found.records,
    sameWidth,
    typed: share,
    holds,
    passes: stated || holds,
    insideValues: found.splits > 0 && found.insideValue / found.splits >= MAX_INSIDE_VALUE,
    rows,
  };
}

/** `sep=X` in the first line: X is the delimiter. */
function statedDelimiter(text: string, lines: readonly Line[]): string | null {
  const first = lines[0];
  if (!first || first.end - first.start > 64) return null;
  const line = stripInvisible(text.slice(first.start, first.end)).replace(/^ +| +$/g, "");
  return /^sep=([^"])$/i.exec(line)?.[1] ?? null;
}

/** Whether the delimiter stands, outside figures and times, in enough records of the reading to be the file's own. */
function competes(delimiter: string, { records }: Measured): boolean {
  const holds = (cell: string): boolean => {
    for (let at = cell.indexOf(delimiter); at >= 0; at = cell.indexOf(delimiter, at + 1)) {
      if (!isInsideValue(cell, at, delimiter)) return true;
    }
    return false;
  };
  const split = records.filter((record) => record.cells.length > 1);
  return split.filter((record) => record.cells.some(holds)).length >= split.length * MIN_SPLIT_RECORDS;
}

/**
 * Whether the passing reading only cuts the rows of the failing one: its cells still hold the other delimiter, and the
 * failing one finds a date or a figure in enough of those records. Lines of an intro, tables of several widths and many
 * text columns make a right reading fail, and the wrong one must not stay alone (`...;-1` and `50`).
 */
const isCutBy = (failing: Measured, passing: Measured): boolean =>
  failing.delimiter !== null &&
  !failing.insideValues &&
  failing.rows >= passing.sameWidth.of * MIN_SPLIT_RECORDS &&
  competes(failing.delimiter, passing);

const score = (c: Measured): number => ratio(c.typed) * ratio(c.sameWidth);

export function splitTable(text: string): TableSplit {
  const lines = linesOf(text);
  if (typeof lines === "string") return { kind: "refused", reason: lines };
  const stated = statedDelimiter(text, lines);
  const delimiters: (string | null)[] = [...new Set([...(stated ? [stated] : []), ...TABLE_DELIMITERS])];
  let measured: Measured[] = [];
  let refused: TextRefusal | null = null;
  /** Delimiters whose reading has too many columns or cells. */
  const tooWide: string[] = [];
  for (const delimiter of [...delimiters, null]) {
    if (delimiter !== null && !text.includes(delimiter)) continue;
    const found =
      delimiter === null
        ? splitByColumns(text, lines)
        : splitByDelimiter(text, lines, delimiter, stated !== null);
    // A reading over a ceiling is no reading: a wrong delimiter must not refuse a file another one reads.
    if (typeof found === "string") {
      refused ??= found;
      if (delimiter !== null && found !== "too-many-rows") tooWide.push(delimiter);
    } else if (found) {
      const reading = measure(delimiter, stated !== null && delimiter === stated, found);
      if (!reading) continue;
      // A failing reading is kept beside passing ones only when all of them cut its rows: the records of a large file are
      // held as few times as can be.
      const all = [...measured, reading];
      const passed = all.filter((c) => c.passes);
      measured = all.filter((c) => c.passes || passed.every((o) => isCutBy(c, o)));
    }
  }
  // Where a reading was over a ceiling and no other holds, the ceiling is the answer, not a leftover reading.
  // Nor may a reading stand in for it whose cells still hold the refused delimiter (`-1,50` cut at its decimal comma).
  if (refused) {
    const passing = measured.filter((c) => c.passes);
    if (passing.length === 0 || tooWide.some((d) => passing.every((c) => !c.stated && competes(d, c)))) {
      return { kind: "refused", reason: refused };
    }
  }
  if (measured.length === 0) {
    const filled = lines.filter(({ start, end }) => text.slice(start, end).trim() !== "").length;
    if (filled > TABLE_LIMITS.maxRows) return { kind: "refused", reason: "too-many-rows" };
  }

  // What failed and is still here beside a passing reading has its rows cut by it.
  const passing = measured.some((c) => c.passes) ? measured : [];
  const plausible = new Set(
    passing.some((c) => c.stated && c.holds && !c.insideValues)
      ? passing.filter((c) => c.stated)
      : passing.filter(
          (c) =>
            c.stated ||
            !c.insideValues ||
            !passing.some(
              // A time under the colon gives way to any other reading; a decimal comma to one typed no worse.
              (o) => !o.insideValues && (c.delimiter === ":" || ratio(o.typed) >= ratio(c.typed)),
            ),
        ),
  );
  // A reading that cuts figures while its cells still hold the delimiter of another one comes after it.
  const cutsFigures = new Set(
    passing.filter(
      (c) =>
        c.insideValues &&
        passing.some((o) => !o.insideValues && o.delimiter !== null && competes(o.delimiter, c)),
    ),
  );
  // Stable: equal readings keep the order of the delimiters.
  const ordered = [...measured].sort(
    (a, b) =>
      Number(plausible.has(b)) - Number(plausible.has(a)) ||
      Number(b.stated) - Number(a.stated) ||
      Number(cutsFigures.has(a)) - Number(cutsFigures.has(b)) ||
      score(b) - score(a),
  );
  const shown = plausible.size > 0 ? ordered.filter((c) => plausible.has(c)) : ordered;
  return {
    kind: "split",
    candidates: shown.map((c) => ({
      delimiter: c.delimiter,
      stated: c.stated,
      records: c.records,
      sameWidth: c.sameWidth,
      typed: c.typed,
      plausible: plausible.has(c),
    })),
    onlyOnePlausible: plausible.size === 1,
  };
}
