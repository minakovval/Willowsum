// The statement period a file prints beside a table (ENG-04 FR 1, FR 3, FR 5): the two texts of its ends, as written.
// What they mean is told by the date code alone, which refuses ambiguous, reversed and overlong periods. A line is a
// period only when every word of it is known; one unknown word and it names none. The cells are file content: rows,
// cells, characters and date attempts are all bounded.
import { parseDate, type ParsedDate } from "./parse.ts";
import { END_WORDS, JOINING_WORDS, PERIOD_NOUNS, START_WORDS } from "./period-words.ts";

/** Rows looked at from each end of the list. */
const ROWS_FROM_EACH_END = 100;
const MAX_CELLS = 32;
const MAX_CHARS = 200;
const MAX_ATOMS = 40;
/** «01.04.2026 23:59:59 PM» and no longer. */
const MAX_DATE_ATOMS = 14;
/** Bounds the whole search; a file that needs more prints no period. */
const MAX_DATE_TRIES = 5000;

const ATOM = /\p{L}[\p{L}\p{M}]*|\d+|\S/gu;
const DASHES = /[\u2010-\u2015\u2212]/g;
const JOINERS = new Set(["-", "~", "\u301c", "\uff5e"]);
const PUNCTUATION = new Set([...JOINERS, ":", ",", ".", "(", ")", "#"]);

interface DateItem {
  readonly date: string;
  readonly dated: boolean;
}
type Item = DateItem | { readonly word: string };

const isDate = (item: Item): item is DateItem => "date" in item;

interface Budget {
  left: number;
}

const isKnown = (word: string): boolean =>
  PERIOD_NOUNS.has(word) || START_WORDS.has(word) || END_WORDS.has(word) || JOINING_WORDS.has(word);

const plainDashes = (text: string): string => text.replace(DASHES, "-");

/** The dates and known words of a cell; null where anything else stands in it. */
function itemsOf(cell: string, budget: Budget): readonly Item[] | null {
  if (cell.length > MAX_CHARS) return null;
  // Dutch «t/m», up to and including.
  const text = cell
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\bt\/m\b/gi, "tot");
  const atoms = [...text.matchAll(ATOM)];
  if (atoms.length > MAX_ATOMS) return null;
  const failed = new Set<number>();

  const dateAt = (at: number, to: number): ParsedDate | null => {
    const [first, last] = [atoms[at]!, atoms[to]!];
    if (budget.left <= 0) return null;
    budget.left--;
    const parsed = parseDate(text.slice(first.index, last.index + last[0].length));
    return parsed && parsed.candidates.length > 0 ? parsed : null;
  };

  // A dash may part two dates or stand inside one, so every end of a date is tried, the longest first.
  const from = (at: number, dates: number): Item[] | null => {
    if (at === atoms.length) return [];
    const key = at * 3 + dates;
    if (failed.has(key)) return null;
    const atom = atoms[at]![0];
    if (dates < 2) {
      for (let to = Math.min(atoms.length, at + MAX_DATE_ATOMS) - 1; to >= at; to--) {
        // A date begins and ends with a digit, or with a month's name or the full stop after a year.
        if (!/^(?:\d+|\p{L}{2,}|\.)$/u.test(atoms[to]![0]) || !/^(?:\d|\p{L}{2})/u.test(atom)) continue;
        const parsed = dateAt(at, to);
        if (!parsed) continue;
        const rest = from(to + 1, dates + 1);
        if (!rest) continue;
        const date = text.slice(atoms[at]!.index, atoms[to]!.index + atoms[to]![0].length);
        return [{ date, dated: parsed.candidates[0]!.year !== null }, ...rest];
      }
    }
    const word = plainDashes(atom.toLowerCase());
    if (isKnown(word) || PUNCTUATION.has(word)) {
      const rest = from(at + 1, dates);
      if (rest) return [{ word }, ...rest];
    }
    failed.add(key);
    return null;
  };
  return from(0, 0);
}

/** A cell that says what its neighbour is: words more than digits, or a colon at its end. */
function isLabel(cell: string): boolean {
  const head = cell.slice(0, MAX_CHARS).trim();
  if (head.endsWith(":")) return true;
  return (head.match(/\p{L}/gu)?.length ?? 0) > (head.match(/\d/g)?.length ?? 0);
}

/** Neighbouring cells of one row that hold only dates and known words. */
type Block = readonly Item[];

/** The blocks of a row, and whether the label in the line above took dates of it. */
function blocksOf(
  row: readonly string[],
  budget: Budget,
  headed: boolean,
): { blocks: Block[]; refused: boolean } {
  const filled = row.slice(0, MAX_CELLS).filter((cell) => cell.trim() !== "");
  const blocks: Block[] = [];
  let open: Item[] = [];
  let before: string | null = null;
  let refused = false;
  const close = () => {
    // Without a word that names the period, a label of something else before the dates takes them.
    const named = open.some((item) => !isDate(item) && PERIOD_NOUNS.has(item.word));
    const taken = before === null ? headed : isLabel(before);
    if (open.some(isDate)) {
      if (named || !taken) blocks.push(open);
      else if (before === null) refused = true;
    }
    open = [];
  };
  for (const cell of filled) {
    const items = itemsOf(cell, budget);
    if (items) open.push(...items);
    else {
      close();
      before = cell;
    }
  }
  close();
  return { blocks, refused };
}

type Ends = readonly [DateItem, DateItem];

/** Both ends in one row: joined by a dash or a word, or named by the period. */
function rangeOf(block: Block): Ends | null {
  const at = block.flatMap((item, i) => (isDate(item) ? [i] : []));
  if (at.length !== 2) return null;
  const between = block.slice(at[0]! + 1, at[1]);
  const joined = between.some(
    (item) => !isDate(item) && (JOINERS.has(item.word) || END_WORDS.has(item.word)),
  );
  const named = block.some((item) => !isDate(item) && PERIOD_NOUNS.has(item.word));
  return joined || named ? [block[at[0]!] as DateItem, block[at[1]!] as DateItem] : null;
}

/** The one date of a row that says it is the start, or the end, of something. */
function endOf(
  blocks: readonly Block[],
  own: ReadonlySet<string>,
  other: ReadonlySet<string>,
): DateItem | null {
  if (blocks.length !== 1) return null;
  const dates = blocks[0]!.filter(isDate);
  const said = blocks[0]!.flatMap((item) => (isDate(item) ? [] : [item.word]));
  return dates.length === 1 && said.some((word) => own.has(word)) && !said.some((word) => other.has(word))
    ? dates[0]!
    : null;
}

const keyOf = (ends: Ends): string =>
  ends.map(({ date }) => plainDashes(date).replace(/\s+/g, "").toLowerCase()).join("~");

/**
 * The texts of the two ends of the one period these records print; null without a period and with two different ones.
 */
export function printedPeriod(
  cells: readonly (readonly string[])[],
  records: readonly number[],
): readonly [string, string] | null {
  const looked =
    records.length > 2 * ROWS_FROM_EACH_END
      ? [...records.slice(0, ROWS_FROM_EACH_END), ...records.slice(-ROWS_FROM_EACH_END)]
      : records;
  const budget: Budget = { left: MAX_DATE_TRIES };
  const found: Ends[] = [];
  let previous: { record: number; blocks: Block[] } | null = null;
  // A label in the last line with anything in it takes a bare range of the next one, and of every one right after that.
  let headed = false;
  for (const record of looked) {
    const row = cells[record] ?? [];
    const { blocks, refused } = blocksOf(row, budget, headed);
    if (row.some((cell) => cell.trim() !== "")) {
      headed =
        refused || row.slice(0, MAX_CELLS).some((cell) => isLabel(cell) && itemsOf(cell, budget) === null);
    }
    found.push(...blocks.flatMap((block) => (rangeOf(block) ? [rangeOf(block)!] : [])));
    if (previous && previous.record === record - 1) {
      const from = endOf(previous.blocks, START_WORDS, END_WORDS);
      const to = endOf(blocks, END_WORDS, START_WORDS);
      if (from && to) found.push([from, to]);
    }
    previous = { record, blocks };
  }
  // Ends without a year tell the date code nothing: they never stand against a period that has both years.
  const dated = found.filter((ends) => ends.every((end) => end.dated));
  const usable = dated.length > 0 ? dated : found;
  // A search cut short may have missed a second period.
  if (budget.left <= 0 || usable.length === 0 || new Set(usable.map(keyOf)).size !== 1) return null;
  return [usable[0]![0].date, usable[0]![1].date];
}
