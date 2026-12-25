// The sign and the direction letters a number format adds to a stored value (ENG-13 FR 7). The bank's screen shows them,
// the file stores a bare number. What they mean is for the proof of direction or the person to say.
import { Decimal } from "@willowsum/domain-kernel";

import type { ParsedNumber } from "../numbers/parse.ts";
import type { CellStyle } from "./styles.ts";
import { CELL_KINDS, type CellKind } from "./values.ts";

/** The shape of a number cell of the proof of direction. */
export interface SignedAmount {
  readonly value: Decimal;
  readonly sign: ParsedNumber["sign"];
  readonly word: string | null;
}

export type SignedColumn =
  | {
      readonly state: "read";
      /** Null where the cell is no stored number. */
      readonly cells: readonly (SignedAmount | null)[];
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
    else section.text += ".,%@".includes(c) ? " " : c;
  }
  return sections;
}

const CURRENCY_SIGN = /(?:(?:US|AU|CA|NZ|HK|SG|NT|MX|R|C|A)(?=\$))?\p{Sc}/gu;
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
// prettier-ignore
const DIRECTION_LETTERS: ReadonlySet<string> = new Set([
  "dr", "cr", "db", "d", "c", "debit", "credit", "debet", "kredit", "s", "h", "soll", "haben",
  "д", "к", "дт", "кт", "деб", "кред", "дебет", "кредит",
]);
const DASH = /[-−–—]/g;
const BETWEEN_DIGITS = /\uE000[^]*[-−–—][^]*\uE000/;
const PLAIN = /^[\s\uE000()+\-−–—.,:'/!]*$/;

interface Added {
  readonly sign: ParsedNumber["sign"];
  readonly word: string | null;
}

const NOTHING: Added = { sign: null, word: null };

/** What the section shows beside the digits; null when it cannot be told. */
function addedBy({ text, digits }: Section): Added | null {
  let word: string | null = null;
  let unknown = false;
  const rest = text.replace(CURRENCY_SIGN, " ").replace(/\p{L}+\.?/gu, (printed) => {
    const plain = printed.replace(".", "");
    if (CURRENCY_CODES.has(plain) || CURRENCY_WORDS.has(plain.toLowerCase())) return " ";
    if (word !== null || !DIRECTION_LETTERS.has(plain.toLowerCase())) unknown = true;
    word = printed;
    return " ";
  });
  if (unknown || !PLAIN.test(rest) || BETWEEN_DIGITS.test(rest)) return null;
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
  return numeric.find(
    ({ condition }) => !condition || HOLDS[condition.operator]!(value.comparedTo(condition.bound)),
  );
}

const ZERO = new Decimal("0");

/** A stored number as the format shows it; null when the format cannot be told. */
export function signedAmount(code: string | null, stored: Decimal): SignedAmount | null {
  if (code === null) return null;
  const sections = sectionsOf(code);
  if (!sections) return null;
  // Zero has no side to show.
  if (stored.isZero()) return { value: ZERO, ...NOTHING };
  const section = sectionFor(sections, stored);
  const added = section && addedBy(section);
  if (!added) return null;
  // A stored minus is the file's own: the format never turns it over.
  if (stored.isNegative()) return { value: stored, sign: "minus", word: added.word };
  const turned = added.sign === "minus" || added.sign === "parentheses";
  return { value: turned ? stored.negated() : stored, ...added };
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
  let marked = false;
  const signed = stored.map((value, row) => {
    if (value === null) return null;
    const { style } = cells[row]!;
    // A book without styles has only the plain style 0.
    const code = style === 0 && styles.length === 0 ? "General" : (styles[style]?.code ?? null);
    const amount = signedAmount(code, value);
    if (amount === null) rows.push(row);
    else if (amount.word !== null || (amount.sign !== null && !value.isNegative())) marked = true;
    return amount;
  });
  if (rows.length > 0) return { state: "open", stored, rows };
  return { state: "read", cells: signed, marked };
}
