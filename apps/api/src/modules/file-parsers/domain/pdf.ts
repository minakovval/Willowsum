// The text layer of a PDF as pages of words (IMP-12@import FR 7, FR 8, FR 13): pure functions over what the reader in
// the isolated worker found. A word keeps the text as printed and its box on the page; nothing here reads money, builds
// a table or joins cells.

/** Technical ceilings of one PDF (IMP-12@import FR 13, IMP-01@import FR 16): over one the file is refused, never cut. */
export const PDF_LIMITS = {
  fileBytes: 25 * 1024 * 1024,
  pages: 60,
  timeoutMs: 180_000,
  /** Heap of the reader's thread. */
  memoryMb: 512,
  /** The heap and the buffers outside it together (unpacked streams live there). */
  totalMemoryMb: 768,
  /** Object numbers the file may use: each is asked whether it is a page of the tree. */
  objects: 200_000,
  /** Characters of the text layer of the whole document (60 dense pages hold about 0.5 million). */
  characters: 4_000_000,
  words: 500_000,
} as const;

/** FR 8: a page with more than this share of unreadable characters goes to scan recognition. */
export const GARBAGE_SHARE = 0.12;

export type PdfWarning = "active-content-ignored" | "mixed-pages" | "visual-order-script";

/** A piece of text as the PDF draws it: the start of its baseline, its direction and size, in page units from the top left. */
export interface PdfRun {
  readonly text: string;
  /** Whether the run was laid out from the right (its text is in logical order all the same). */
  readonly rtl: boolean;
  /** The left end of the drawn run on its baseline (for upright text), before any reordering. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Degrees clockwise, 0 for upright text. */
  readonly angle: number;
}

/** One word: `x`, `y` — the top left corner of its box, in points from the page's top left corner as it is shown. */
export interface PdfWord {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
}

export interface PdfPage {
  /** From 1. */
  readonly page: number;
  readonly width: number;
  readonly height: number;
  /** `scan`: no usable text layer — the page needs scan recognition (FR 8). */
  readonly verdict: "text" | "scan";
  readonly reason: "empty" | "garbage" | null;
  /** The words in logical reading order; none on a `scan` page. */
  readonly words: readonly PdfWord[];
}

export interface PdfText {
  readonly pages: readonly PdfPage[];
  readonly warnings: readonly PdfWarning[];
}

const RTL_LETTER = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
const LETTER = /\p{L}/u;
const DIGIT = /\p{Nd}/u;
// The replacement character, private-use, unassigned, surrogate and control characters: a font without a character map.
const GARBAGE = /[\uFFFD\p{Co}\p{Cn}\p{Cs}\p{Cc}]/u;
// U+0900–U+0DFF: Devanagari … Sinhala (EC3).
const INDIC = /[\u0900-\u0DFF]/u;

type Direction = "rtl" | "ltr" | "neutral";

function directionOf(text: string): Direction {
  for (const char of text) {
    if (RTL_LETTER.test(char) && !DIGIT.test(char)) return "rtl";
    if (LETTER.test(char)) return "ltr";
  }
  return "neutral";
}

const isNumber = (text: string): boolean => DIGIT.test(text) && directionOf(text) === "neutral";

interface Placed {
  readonly text: string;
  readonly direction: Direction;
  /** Whether the gap before this word (in visual order) is as wide as between columns: a phrase never crosses it. */
  readonly apart: boolean;
  /** Whether it goes on the number before it: «1 234,56». */
  readonly sameNumber: boolean;
}

/**
 * The order of a line's words between how they are seen (left to right) and how they are read: in a right-to-left line
 * the words go from the right, while a Latin phrase or a number with spaces inside keeps its own order; in a
 * left-to-right line a right-to-left phrase is turned. The same turn leads both ways. Returns indexes.
 */
function turned(words: readonly Placed[], base: "rtl" | "ltr"): number[] {
  const opposite: Direction = base === "rtl" ? "ltr" : "rtl";
  const groups: number[][] = [];
  let from = 0;
  while (from < words.length) {
    let to = from;
    for (let next = from + 1; next < words.length; next++) {
      const word = words[next]!;
      if (word.apart || word.direction === base) break;
      if (words[from]!.direction === opposite) {
        // A phrase goes on to its last word of the same direction; a number that follows Latin text belongs to it.
        if (word.direction === opposite || (base === "rtl" && isNumber(word.text))) to = next;
      } else if (base === "rtl" && word.sameNumber && next === to + 1) to = next;
      else break;
    }
    groups.push(Array.from({ length: to - from + 1 }, (_, i) => from + i));
    from = to + 1;
  }
  return base === "rtl" ? groups.reverse().flat() : groups.flatMap((group) => group.reverse());
}

function baseOf(texts: readonly string[]): "rtl" | "ltr" {
  let rtl = 0;
  let ltr = 0;
  for (const text of texts)
    for (const char of text) {
      if (RTL_LETTER.test(char) && !DIGIT.test(char)) rtl++;
      else if (LETTER.test(char)) ltr++;
    }
  return rtl > ltr ? "rtl" : "ltr";
}

const GROUP_START = /(?:^|\D)\p{Nd}{1,3}$/u;
const GROUP_NEXT = /^\p{Nd}{3}(?!\p{Nd})/u;

// A soft hyphen between two letters is where a word may break; anywhere else a font has drawn a sign with it.
const BREAK_IN_WORD = /(?<=[\p{L}\p{M}])\u00AD(?=\p{L})/gu;
// Format characters that are not the soft hyphen; the Arabic number signs are visible and stay in the text.
const MARK = String.raw`(?:(?![\u00AD\p{Script=Arabic}\u06DD\u070F])\p{Cf})`;
const MARKS = new RegExp(MARK, "gu");
const HIDDEN_SIGN = new RegExp(
  String.raw`[\p{Nd}\p{Sc}]\s*${MARK}|${MARK}\s*[\p{Nd}\p{Sc}]|^(?:\s*${MARK})+\s*$`,
  "u",
);

/**
 * The text of a run with every drawn sign kept (FR 7): a minus that the font maps to a soft hyphen is a minus again.
 * `null` — another format character is drawn where a sign can stand (by a number, or on its own), so what the page
 * shows is not known and the file is refused.
 */
export function signsKept(text: string): string | null {
  if (HIDDEN_SIGN.test(text)) return null;
  return text.replace(MARKS, "").replace(BREAK_IN_WORD, "").replaceAll("\u00AD", "-");
}

/**
 * FR 7: the words of a drawn run with their own boxes. The run's text is already in logical order, so a right-to-left
 * run is laid out from its right end; a word's place inside the run is its share of the run's characters.
 */
export function wordsOf(run: PdfRun): PdfWord[] {
  const texts = run.text.split(/\s+/u).filter((text) => text !== "");
  if (texts.length === 0) return [];
  const placed = texts.map((text, i): Placed => ({
    text,
    direction: directionOf(text),
    apart: false,
    sameNumber: i > 0 && GROUP_START.test(texts[i - 1]!) && GROUP_NEXT.test(text),
  }));
  const seen = turned(placed, run.rtl ? "rtl" : "ltr");
  const lengthOf = (text: string) => [...text].length;
  const leading = lengthOf(/^\s*/u.exec(run.text)![0]);
  const trailing = lengthOf(/\s*$/u.exec(run.text)![0]);
  const total = leading + trailing + texts.length - 1 + texts.reduce((sum, text) => sum + lengthOf(text), 0);
  const step = run.width / total;
  const radians = (run.angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const words = new Array<PdfWord>(texts.length);
  let at = run.rtl ? trailing : leading;
  for (const index of seen) {
    const text = texts[index]!;
    const length = lengthOf(text);
    const along = at * step;
    words[index] = box(run, text, along * cos, along * sin, length * step, cos, sin);
    at += length + 1;
  }
  return words;
}

const round = (value: number): number => Math.round(value * 100) / 100;

/** The upright box around a word drawn at an angle from its baseline. */
function box(
  run: PdfRun,
  text: string,
  dx: number,
  dy: number,
  width: number,
  cos: number,
  sin: number,
): PdfWord {
  const [x, y] = [run.x + dx, run.y + dy];
  const xs = [x, x + width * cos, x + run.height * sin, x + width * cos + run.height * sin];
  const ys = [y, y + width * sin, y - run.height * cos, y + width * sin - run.height * cos];
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  return {
    text,
    x: round(left),
    y: round(top),
    width: round(Math.max(...xs) - left),
    height: round(Math.max(...ys) - top),
    angle: run.angle,
  };
}

/**
 * FR 7: the page's words line by line from the top, each line in the order it is read; turned text follows as drawn.
 * The page has one direction, so every row of a table gives its columns in the same order.
 */
export function logicalOrder(words: readonly PdfWord[]): PdfWord[] {
  const upright = words.filter((word) => word.angle === 0);
  const lines: { middle: number; height: number; words: PdfWord[] }[] = [];
  for (const word of [...upright].sort((a, b) => a.y + a.height / 2 - (b.y + b.height / 2))) {
    const middle = word.y + word.height / 2;
    const line = lines.at(-1);
    if (line && middle - line.middle <= Math.min(line.height, word.height) / 2) line.words.push(word);
    else lines.push({ middle, height: word.height, words: [word] });
  }
  const base = baseOf(upright.map((word) => word.text));
  const ordered = lines.flatMap(({ words: line }) => {
    line.sort((a, b) => a.x - b.x);
    const placed = line.map((word, i): Placed => {
      const before = line[i - 1];
      const gap = before ? word.x - (before.x + before.width) : 0;
      return {
        text: word.text,
        direction: directionOf(word.text),
        apart: gap > word.height,
        sameNumber:
          before !== undefined &&
          gap < word.height * 0.6 &&
          GROUP_START.test(before.text) &&
          GROUP_NEXT.test(word.text),
      };
    });
    return turned(placed, base).map((i) => line[i]!);
  });
  return [...ordered, ...words.filter((word) => word.angle !== 0)];
}

/** FR 8: whether the page's text layer is usable: not empty and at most 12 % of unreadable characters. */
export function pageVerdict(words: readonly PdfWord[]): Pick<PdfPage, "verdict" | "reason"> {
  let all = 0;
  let garbage = 0;
  for (const { text } of words)
    for (const char of text) {
      all++;
      if (GARBAGE.test(char)) garbage++;
    }
  if (all === 0) return { verdict: "scan", reason: "empty" };
  return garbage / all > GARBAGE_SHARE
    ? { verdict: "scan", reason: "garbage" }
    : { verdict: "text", reason: null };
}

export function pdfPage(page: number, width: number, height: number, runs: readonly PdfRun[]): PdfPage {
  const words = runs.flatMap(wordsOf);
  const { verdict, reason } = pageVerdict(words);
  return {
    page,
    width: round(width),
    height: round(height),
    verdict,
    reason,
    words: verdict === "text" ? logicalOrder(words) : [],
  };
}

export function pdfWarnings(pages: readonly PdfPage[], activeContent: boolean): PdfWarning[] {
  const warnings: PdfWarning[] = [];
  if (activeContent) warnings.push("active-content-ignored");
  if (new Set(pages.map((page) => page.verdict)).size > 1) warnings.push("mixed-pages");
  if (pages.some((page) => page.words.some((word) => INDIC.test(word.text))))
    warnings.push("visual-order-script");
  return warnings;
}
