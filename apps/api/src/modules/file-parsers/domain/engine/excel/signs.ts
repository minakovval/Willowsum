// The sign and the direction letters a number format adds to a stored value (ENG-13 FR 7). The bank's screen shows them,
// the file stores a bare number. What they mean is for the proof of direction or the person to say.
import { Decimal } from "@willowsum/domain-kernel";

import type { DirectionCell } from "../direction/decide.ts";
import { standsInFormat } from "../direction/words.ts";
import type { ParsedNumber } from "../numbers/parse.ts";
import type { CellStyle } from "./styles.ts";
import { CELL_KINDS, type CellKind } from "./values.ts";

export type SignedColumn =
  | {
      readonly state: "read";
      /** Null where the cell is no stored number. */
      readonly cells: readonly (DirectionCell | null)[];
      /** The format added a sign or letters to some cell: the column carries a mark. */
      readonly marked: boolean;
    }
  /** Some format cannot be told: the direction of the column is an open field, and no sign is applied. */
  | {
      readonly state: "open";
      readonly stored: readonly (Decimal | null)[];
      readonly rows: readonly number[];
    };

interface Condition {
  readonly operator: string;
  readonly bound: Decimal;
}

interface Section {
  /** The literal text, with `\uE000` where digits stand. */
  text: string;
  digits: boolean;
  condition: Condition | null;
}

const COLOUR = /^(?:black|blue|cyan|green|magenta|red|white|yellow|color ?\d{1,2})$/i;
const CONDITION = /^(<=|>=|<>|<|>|=) ?(-?\d{1,15}(?:\.\d{1,15})?)$/;
/** `[$€-407]`, `[$-409]`: a currency text and a locale. */
const LOCALE = /^\$([^-]*)(?:-[0-9A-Za-z]{1,16})?$/;
const IGNORED = /^(?:DBNum\d|NatNum\d{1,2})$/i;
const MAX_CODE = 255;

/** Null for a broken code. */
function sectionsOf(code: string): Section[] | null {
  // The mark of the digits is no letter of a format.
  if (code.length > MAX_CODE || code.includes("\uE000")) return null;
  const fresh = (): Section => ({ text: "", digits: false, condition: null });
  const sections = [fresh()];
  let section = sections[0]!;
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (c === ";") {
      if (sections.push((section = fresh())) > 4) return null;
    } else if (c === '"') {
      const end = code.indexOf('"', i + 1);
      if (end < 0) return null;
      section.text += code.slice(i + 1, end);
      i = end;
    } else if (c === "[") {
      const end = code.indexOf("]", i + 1);
      if (end < 0) return null;
      const inside = code.slice(i + 1, end);
      const condition = CONDITION.exec(inside);
      const locale = LOCALE.exec(inside);
      if (condition) section.condition = { operator: condition[1]!, bound: new Decimal(condition[2]!) };
      else if (locale) section.text += ` ${locale[1]!} `;
      else if (!COLOUR.test(inside) && !IGNORED.test(inside)) return null;
      i = end;
    } else if (c === "\\" || c === "_" || c === "*") {
      if (i + 1 >= code.length) return null;
      // `_x` and `*x` are padding: they show a blank or a filler.
      section.text += c === "\\" ? code[i + 1]! : " ";
      i++;
    } else if ("0#?".includes(c)) {
      section.digits = true;
      section.text += "\uE000";
    } else if (code.slice(i, i + 7).toLowerCase() === "general") {
      section.digits = true;
      section.text += "\uE000";
      i += 6;
    } else if ((c === "E" || c === "e") && (code[i + 1] === "+" || code[i + 1] === "-")) i++;
    else section.text += "%@".includes(c) ? " " : c;
  }
  return sections;
}

/**
 * The text a format shows beside a positive number, where it may name a currency (ENG-05@engine FR 3): `#,##0.00 "₴"`,
 * `[$€-407]`, `[$UAH]`. Null for a broken code or one that shows no letter and no sign.
 */
export function textOfFormat(code: string): string | null {
  const shown = sectionsOf(code)?.[0]?.text.replaceAll("\uE000", "1").trim();
  return shown && /[\p{L}\p{Sc}]/u.test(shown) ? shown : null;
}

/** A sign of money; `S/` of the sol is one, not the «S» of «Soll». */
const CURRENCY_SIGN = /(?:(?:US|AU|CA|NZ|HK|SG|NT|MX|R|C|A)(?=\$))?\p{Sc}|(?<!\p{L})S\/(?!\p{L})\.?/gu;
const CURRENCY_CODES: ReadonlySet<string> = new Set(Intl.supportedValuesOf("currency"));
const CURRENCY_WORDS: ReadonlySet<string> = new Set([
  "грн",
  "гривень",
  "zł",
  "kč",
  "kr",
  "ft",
  "lei",
  "fr",
  "rs",
  "руб",
  "лв",
  "р",
]);
const DASH = /[-−–—]/g;
/** «5.-», «5,-», «500/-»: the dash may close a whole amount, as `parseNumber` doubts it. */
const DOUBTFUL_DASH = /[.,/:]\s*[-−–—]|[-−–—]\s*[.,/:]/;
const PLAIN = /^[\s\uE000()+\-−–—.,:'/!]*$/;

interface Added {
  readonly sign: ParsedNumber["sign"];
  readonly word: string | null;
}

const NOTHING: Added = { sign: null, word: null };

/** One pass: a pattern would try every pair of digits around every dash, for each cell of a column. */
const dashBetweenDigits = (text: string): boolean =>
  /[-−–—]/.test(text.slice(text.indexOf("\uE000"), text.lastIndexOf("\uE000") + 1));

/** What the section shows beside the digits; null when it cannot be told. */
function addedBy({ text, digits }: Section): Added | null {
  let word: string | null = null;
  let unknown = false;
  const rest = text.replace(CURRENCY_SIGN, " ").replace(/\p{L}+\.?/gu, (printed) => {
    const plain = printed.replace(".", "");
    if (CURRENCY_CODES.has(plain) || CURRENCY_WORDS.has(plain.toLowerCase())) return " ";
    if (word !== null || !standsInFormat(plain)) unknown = true;
    // Without its dot, so the dictionary finds it again.
    word = plain;
    return " ";
  });
  if (unknown || !PLAIN.test(rest) || dashBetweenDigits(rest) || DOUBTFUL_DASH.test(rest)) return null;
  // A section without digits hides the value: it may show nothing at all, but no sign in its place.
  if (!digits) return rest.trim() === "" && word === null ? NOTHING : null;
  const dashes = rest.match(DASH)?.length ?? 0;
  const plus = rest.split("+").length - 1;
  const open = rest.split("(").length - 1;
  const close = rest.split(")").length - 1;
  if (open !== close || open + dashes + plus > 1) return null;
  if (open === 1 && rest.indexOf("(") > rest.indexOf(")")) return null;
  const sign = open ? "parentheses" : dashes ? "minus" : plus ? "plus-sign" : null;
  return { sign, word };
}

const HOLDS: Readonly<Record<string, (order: number) => boolean>> = {
  "<": (order) => order < 0,
  "<=": (order) => order <= 0,
  "=": (order) => order === 0,
  "<>": (order) => order !== 0,
  ">=": (order) => order >= 0,
  ">": (order) => order > 0,
};

/** The section Excel shows the value with; undefined where it would show «###». */
function sectionFor(sections: readonly Section[], value: Decimal): Section | undefined {
  const numeric = sections.slice(0, 3);
  if (!numeric.some((section) => section.condition)) {
    return value.isNegative() ? (numeric[1] ?? numeric[0]) : numeric[0];
  }
  // Which of the two others a value outside the only condition takes is not certain.
  if (numeric.length === 3 && numeric[0]!.condition && !numeric[1]!.condition && !numeric[2]!.condition) {
    return undefined;
  }
  return numeric.find(
    ({ condition }) => !condition || HOLDS[condition.operator]!(value.comparedTo(condition.bound)),
  );
}

const ZERO = new Decimal("0");
const isTurned = (added: Added | null) => added?.sign === "minus" || added?.sign === "parentheses";

/**
 * Whether the screen may show a stored minus as it shows a plus: the format turns positive values over, and the minus has
 * no sign in a section of its own.
 */
function losesMinus(sections: readonly Section[], stored: Decimal, section: Section, added: Added): boolean {
  if (isTurned(added)) return sectionFor(sections, stored.negated()) === section;
  return sections.slice(0, 3).some((other) => isTurned(addedBy(other)));
}

interface Shown {
  readonly amount: DirectionCell;
  /** The screen shows a minus or parentheses: the section's own, or the one Excel adds where there is but one section. */
  readonly minus: boolean;
}

function shownAs(code: string | null, stored: Decimal): Shown | null {
  if (code === null) return null;
  const sections = sectionsOf(code);
  if (!sections) return null;
  // Zero has no side to show.
  if (stored.isZero()) return { amount: { value: ZERO, ...NOTHING }, minus: false };
  const section = sectionFor(sections, stored);
  const added = section && addedBy(section);
  if (!added) return null;
  // A stored minus is the file's own, unless the format makes it look like a plus.
  if (stored.isNegative()) {
    if (losesMinus(sections, stored, section, added)) return null;
    const implicit = sections.length === 1 && !section.condition;
    return {
      amount: { value: stored, sign: "minus", word: added.word },
      minus: isTurned(added) || implicit,
    };
  }
  const turned = isTurned(added);
  return { amount: { value: turned ? stored.negated() : stored, ...added }, minus: turned };
}

/** A stored number as the format shows it; null when the format cannot be told. */
export function signedAmount(code: string | null, stored: Decimal): DirectionCell | null {
  return shownAs(code, stored)?.amount ?? null;
}

export interface NumberCell {
  readonly text: string;
  readonly kind: CellKind;
  readonly style: number;
}

/** An amount column of a sheet. Cells of other kinds are the number reader's. */
export function signedColumn(cells: readonly NumberCell[], styles: readonly CellStyle[]): SignedColumn {
  const stored = cells.map(({ text, kind }) => (kind === CELL_KINDS.number ? new Decimal(text) : null));
  const rows: number[] = [];
  /** Negative values the screen shows without a minus. */
  const bare: number[] = [];
  let marked = false;
  let turned = false;
  const signed = stored.map((value, row) => {
    if (value === null) return null;
    const { style } = cells[row]!;
    // A book without styles has only the plain style 0.
    const code = style === 0 && styles.length === 0 ? "General" : (styles[style]?.code ?? null);
    const shown = shownAs(code, value);
    if (shown === null) {
      rows.push(row);
      return null;
    }
    const { amount } = shown;
    if (value.isNegative() && !shown.minus) bare.push(row);
    if (value.greaterThan(0) && shown.minus) turned = true;
    if (amount.word !== null || (amount.sign !== null && !value.isNegative())) marked = true;
    return amount;
  });
  // Beside a positive value another style turns over, such a minus is shown as a plus.
  if (turned) for (const row of bare) rows.push(row);
  if (rows.length > 0) return { state: "open", stored, rows: rows.sort((a, b) => a - b) };
  return { state: "read", cells: signed, marked };
}
