// One cell as a number (ENG-03 FR 2, FR 3, FR 7): a sign, groups of digits with their separators, and the text around
// them. A cell has at most two readings, by the decimal mark. The text is returned and judged by the caller; text nobody
// allowed makes the cell unreadable. No expression here backtracks and a cell is bounded, so the work is linear.
import { AMOUNT_MAX_INTEGER_DIGITS, AMOUNT_MAX_SCALE, Decimal } from "@willowsum/domain-kernel";

import { hidesDigitBreak, stripInvisible } from "../text/clean.ts";
import { MAX_SHAPED_CHARS } from "../table/shape.ts";

export const DECIMAL_MARKS = ["dot", "comma"] as const;
export type DecimalMark = (typeof DECIMAL_MARKS)[number];

export const otherMark = (mark: DecimalMark): DecimalMark => (mark === "dot" ? "comma" : "dot");

/** Whether the text before or after the number may stand there («€», «DR»). */
export type TextAllowed = (text: string, side: "before" | "after") => boolean;

export interface ParsedNumber {
  readonly sign: "minus" | "plus-sign" | "parentheses" | null;
  /** The first group is empty when the number starts with its mark («.50»). */
  readonly groups: readonly string[];
  /** One between every two groups; every kind of space is « », both apostrophes are «'». */
  readonly separators: readonly string[];
  /** The mark of a whole amount written «5.-» or «5,-». */
  readonly wholeMark: "." | "," | null;
  readonly before: string;
  readonly after: string;
}

const SEPARATORS: ReadonlyMap<string, string> = new Map([
  [".", "."],
  [",", ","],
  ["'", "'"],
  ["’", "'"],
  [" ", " "],
  ["\u00a0", " "],
  ["\u202f", " "],
]);
const SIGNS: ReadonlySet<string> = new Set(["-", "−", "+", "(", ")"]);
const WHOLE = /^[.,][-–]/;
/** A dash beside a mark or a slash («5 Fr.-», «500/-») may close a whole amount or be a minus: nothing is guessed. */
const DOUBTFUL_DASH = /[.,/:=]\s*[-−–—]|[-−–—]\s*[.,/:=]/;
/** The same before the number («Rs.-500»): there only a dash written right against the mark is in doubt. */
const GLUED_DASH = /[.,/:=][-−]/;
/** A dash that is no minus, a share, or a digit of another script, wherever it stands. */
const FOREIGN = /(?!-)\p{Pd}|[%‰‱٪]|(?![0-9])\p{N}/u;
/** The en dash of «5.–» is part of the mark of a whole amount. */
const DASH_OF_WHOLE = /(?<=[0-9][.,])–/;
const LETTER = /\p{L}/u;
const DIGIT = /[0-9]/;

interface Around {
  readonly text: string;
  readonly signs: readonly string[];
}

/** Takes the signs out of the text on one side of the number. A dash inside a word is not a sign. */
function takeSigns(side: string): Around | null {
  const signs: string[] = [];
  let text = "";
  for (let i = 0; i < side.length; i++) {
    const c = side[i]!;
    if (!SIGNS.has(c)) {
      text += c;
      continue;
    }
    if (LETTER.test(side[i - 1] ?? "") && LETTER.test(side[i + 1] ?? "")) return null;
    signs.push(c);
    text += " ";
  }
  return { text: text.trim(), signs };
}

function signOf(before: readonly string[], after: readonly string[]): ParsedNumber["sign"] | undefined {
  const all = [...before, ...after];
  if (all.length === 0) return null;
  if (all.length === 2 && before[0] === "(" && after[0] === ")") return "parentheses";
  if (all.length !== 1 || all[0] === "(" || all[0] === ")") return undefined;
  return all[0] === "+" ? "plus-sign" : "minus";
}

function tokens(core: string): Pick<ParsedNumber, "groups" | "separators"> | null {
  const groups = [""];
  const separators: string[] = [];
  for (let i = 0; i < core.length; i++) {
    const c = core[i]!;
    if (DIGIT.test(c)) {
      groups[groups.length - 1] += c;
      continue;
    }
    const separator = SEPARATORS.get(c);
    // Two separators in a row are no number; only the leading mark has no digits before it.
    if (separator === undefined || (i > 0 && !DIGIT.test(core[i - 1]!))) return null;
    separators.push(separator);
    groups.push("");
  }
  return { groups, separators };
}

/**
 * One reading asks for the same cell about ten times. Only a number with no text beside it is kept: `allows` was never
 * asked about it, so it reads the same for every caller. The bound keeps the memory small whatever the file.
 */
const MAX_KEPT = 20_000;
const kept = new Map<string, ParsedNumber>();

/** Null for a cell that is no number under any mark. An empty cell is the caller's to tell (`isNoValue`). */
export function parseNumber(cell: string, allows: TextAllowed): ParsedNumber | null {
  if (cell.length > MAX_SHAPED_CHARS) return null;
  const known = kept.get(cell);
  if (known) return known;
  const parsed = readNumber(cell, allows);
  if (parsed && parsed.before === "" && parsed.after === "") {
    if (kept.size >= MAX_KEPT) kept.clear();
    kept.set(cell, parsed);
  }
  return parsed;
}

function readNumber(cell: string, allows: TextAllowed): ParsedNumber | null {
  if (hidesDigitBreak(cell)) return null;
  const seen = stripInvisible(cell).trim();
  if (FOREIGN.test(seen.replace(DASH_OF_WHOLE, "-"))) return null;
  let first = 0;
  while (first < seen.length && !DIGIT.test(seen[first]!)) first++;
  if (first === seen.length) return null;
  let last = seen.length - 1;
  while (!DIGIT.test(seen[last]!)) last--;

  let head = seen.slice(0, first);
  let tail = seen.slice(last + 1);
  let start = first;
  const edge = head.at(-1);
  if (edge === "'" || edge === "’") return null;
  if (edge === "." || edge === ",") {
    const beforeIt = head.at(-2) ?? "";
    // «Rs.500»: the dot belongs to the word, and the caller judges it with the word.
    if (LETTER.test(beforeIt)) {
      if (edge === ",") return null;
    } else {
      if (SEPARATORS.has(beforeIt) && beforeIt.trim() !== "") return null;
      head = head.slice(0, -1);
      start = first - 1;
    }
  }

  let wholeMark: ParsedNumber["wholeMark"] = null;
  if (WHOLE.test(tail)) {
    wholeMark = tail[0] === "." ? "." : ",";
    tail = tail.slice(2);
  } else if (/^[.,'’]/.test(tail)) return null;
  if (GLUED_DASH.test(head) || DOUBTFUL_DASH.test(tail)) return null;

  const left = takeSigns(head);
  const right = takeSigns(tail);
  if (left === null || right === null) return null;
  // After «.-» no sign and no other dash follows.
  if (wholeMark !== null && right.signs.some((sign) => sign !== ")")) return null;
  const sign = signOf(left.signs, right.signs);
  if (sign === undefined) return null;
  const [before, after] = [left.text, right.text];
  if (before !== "" && !allows(before, "before")) return null;
  if (after !== "" && !allows(after, "after")) return null;

  const number = tokens(seen.slice(start, last + 1));
  return number && { ...number, sign, wholeMark, before, after };
}

const CHARS: Readonly<Record<DecimalMark, string>> = { dot: ".", comma: "," };

/** Groups of three after a first one of one to three, or Indian grouping, which has commas and a decimal dot. */
function isGrouped(groups: readonly string[], separators: readonly string[], mark: DecimalMark): boolean {
  if (groups.length === 1) return true;
  const kind = separators[0]!;
  if (separators.some((separator) => separator !== kind) || kind === CHARS[mark]) return false;
  const [first, ...rest] = groups as [string, ...string[]];
  if (first === "" || first.startsWith("0")) return false;
  if (first.length <= 3 && rest.every((group) => group.length === 3)) return true;
  return (
    kind === "," &&
    mark === "dot" &&
    first.length <= 2 &&
    rest.at(-1)!.length === 3 &&
    rest.slice(0, -1).every((group) => group.length === 2)
  );
}

/** The exact value under one decimal mark, or null where the cell cannot be written so or is too long to be stored. */
export function valueOf(parsed: ParsedNumber, mark: DecimalMark): Decimal | null {
  const { groups, separators, wholeMark, sign } = parsed;
  let whole = groups;
  let between = separators;
  let fraction = "";
  if (wholeMark !== null) {
    if (separators.includes(wholeMark)) return null;
    // «1.234,-» is written with the comma as the decimal mark and in no other way.
    const marked = separators.some((separator) => separator === "." || separator === ",");
    if (marked && wholeMark !== CHARS[mark]) return null;
  } else {
    const at = separators.indexOf(CHARS[mark]);
    if (at >= 0) {
      if (at !== separators.length - 1) return null;
      fraction = groups.at(-1)!;
      whole = groups.slice(0, -1);
      between = separators.slice(0, -1);
      // «012.345»: a padded figure that may be 12345 or 12.345. FR 4 has no proof for it, so it is not read.
      if (separators.length === 1 && fraction.length === 3 && /^0[0-9]{1,2}$/.test(groups[0]!)) return null;
    }
  }
  if (fraction === "" && whole[0] === "") return null;
  if (!isGrouped(whole, between, mark)) return null;
  const digits = whole.join("").replace(/^0+/, "");
  // A longer figure is rounded by `Decimal`, and a rounded amount must never be silent.
  if (digits.length > AMOUNT_MAX_INTEGER_DIGITS || fraction.length > AMOUNT_MAX_SCALE) return null;
  const value = new Decimal(`${digits || "0"}${fraction && `.${fraction}`}`);
  return (sign === "minus" || sign === "parentheses") && !value.isZero() ? value.negated() : value;
}

/** How many digits are printed after the mark under this reading. */
export function printedDecimals(parsed: ParsedNumber, mark: DecimalMark): number {
  const at = parsed.separators.indexOf(CHARS[mark]);
  return at < 0 || parsed.wholeMark !== null ? 0 : parsed.groups.at(-1)!.length;
}
