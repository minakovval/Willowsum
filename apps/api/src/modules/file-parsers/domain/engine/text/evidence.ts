// What the bytes outside ASCII say about every single-byte reading (ENG-01 FR 3), without decoding the file 22 times:
// one pass keeps a histogram and each distinct «byte before, byte, byte after», and every reading is judged on those.
import { monthNumber } from "../../month-names.ts";
import { COMMON_SIGNS, CURRENCY_SIGNS, FIGURE_WORDS, LANGUAGE_LETTERS } from "./languages.ts";
import { codeTable, type SingleByteEncoding } from "./tables.ts";

export interface Evidence {
  readonly count: Uint32Array;
  /** Distinct (byte ≥ 0x80, previous, next) as `(byte - 128) << 16 | previous << 8 | next`. */
  readonly contexts: readonly number[];
}

export function collectEvidence(bytes: Uint8Array): Evidence {
  const count = new Uint32Array(256);
  const seen = new Uint8Array(1 << 23);
  const contexts: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b < 128) continue;
    count[b]!++;
    const key = ((b - 128) << 16) | ((bytes[i - 1] ?? 32) << 8) | (bytes[i + 1] ?? 32);
    if (!seen[key]) {
      seen[key] = 1;
      contexts.push(key);
    }
  }
  return { count, contexts };
}

const byteOf = (key: number) => 128 + (key >> 16);
const previousOf = (key: number) => (key >> 8) & 255;
const nextOf = (key: number) => key & 255;

const SCRIPTS = [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u];
/** Non-letters that do sit inside a word: spaces, dashes, quotes, apostrophes, the middle dot, the soft hyphen. */
const JOINER = /[\s\p{Pd}\p{Pi}\p{Pf}\p{Ps}\p{Pe}\p{Cf}’‘ʼ‚„·]/u;

interface Char {
  readonly text: string;
  readonly letter: boolean;
  readonly script: number;
  readonly upper: boolean;
  readonly lower: boolean;
  readonly joiner: boolean;
  readonly digit: boolean;
}

const charsOf = new Map<SingleByteEncoding, readonly Char[]>();

function chars(encoding: SingleByteEncoding): readonly Char[] {
  let list = charsOf.get(encoding);
  if (list) return list;
  list = Array.from(codeTable(encoding), (code): Char => {
    const text = code < 0 ? "\ufffd" : String.fromCharCode(code);
    return {
      text,
      letter: /[\p{L}\p{M}]/u.test(text),
      script: 1 + SCRIPTS.findIndex((script) => script.test(text)),
      upper: /\p{Lu}/u.test(text),
      lower: /\p{Ll}/u.test(text),
      joiner: JOINER.test(text),
      digit: /[0-9]/.test(text),
    };
  });
  charsOf.set(encoding, list);
  return list;
}

/** Every byte of the file has text in this encoding. */
export function isValid(evidence: Evidence, encoding: SingleByteEncoding): boolean {
  const table = codeTable(encoding);
  return evidence.count.every((n, b) => n === 0 || table[b]! >= 0);
}

const mixes = (a: Char, b: Char) =>
  a.letter && b.letter && a.script > 0 && b.script > 0 && a.script !== b.script;

/** ENG-01 FR 3: the reading lives. */
export function isAlive(evidence: Evidence, encoding: SingleByteEncoding): boolean {
  if (!isValid(evidence, encoding)) return false;
  const list = chars(encoding);
  return evidence.contexts.every((key) => {
    const [before, c, after] = [list[previousOf(key)]!, list[byteOf(key)]!, list[nextOf(key)]!];
    if (mixes(before, c) || mixes(c, after)) return false;
    if (!c.letter) return c.joiner || !(before.letter && after.letter);
    // «5х40»: the Cyrillic «х» between figures is a size sign, not a broken amount.
    return !(before.digit && after.digit) || c.text === "х" || c.text === "Х";
  });
}

const WEIGHTS: readonly ReadonlyMap<string, number>[] = LANGUAGE_LETTERS.map(
  (letters) =>
    new Map(
      Array.from(letters).flatMap((letter, i): [string, number][] => {
        const weight = i < 10 ? 4 : i < 20 ? 2 : 1;
        const capital = letter.toUpperCase();
        return capital === letter
          ? [[letter, weight]]
          : [
              [letter, weight],
              [capital, weight],
            ];
      }),
    ),
);

const signWeight = (sign: string): number =>
  CURRENCY_SIGNS.includes(sign) ? 4 : COMMON_SIGNS.includes(sign) ? 3 : -2;

const USUAL = new Set(Array.from(LANGUAGE_LETTERS.join("") + COMMON_SIGNS));

const isUsual = (c: string): boolean => USUAL.has(c) || USUAL.has(c.toLowerCase()) || /\p{Sc}/u.test(c);

/**
 * Characters of three or four bytes a text holds: Thai, Vietnamese, punctuation and signs, CJK, emoji. DOS Cyrillic
 * makes such sequences too («умо»), but of other characters.
 */
const WIDE_TEXT =
  /[\u0e00-\u0e7f\u1e00-\u1eff\u2000-\u214f\u3000-\u30ff\u4e00-\u9fff\uac00-\ud7a3\uff00-\uffef\u{1f000}-\u{1faff}\u{20000}-\u{3ffff}]/u;

/**
 * A file that is not strictly UTF-8 but mostly is: most of its sequences outside ASCII are whole UTF-8 characters, and
 * most of those are ones a text holds. Pairs of bytes of a single-byte page make valid sequences too («Сі» is one), but
 * rarely such characters and seldom more of them than of broken bytes. A character cut at the very end is no broken one.
 */
export function isDamagedUtf8(bytes: Uint8Array): boolean {
  let whole = 0;
  let usual = 0;
  let broken = 0;
  let cut = false;
  for (let i = 0; i < bytes.length;) {
    const lead = bytes[i]!;
    if (lead < 128) {
      i++;
      continue;
    }
    const size = lead < 0xc2 ? 0 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : lead < 0xf5 ? 4 : 0;
    let low = lead === 0xe0 ? 0xa0 : lead === 0xf0 ? 0x90 : 0x80;
    let high = lead === 0xed ? 0x9f : lead === 0xf4 ? 0x8f : 0xbf;
    let k = 1;
    for (; k < size && i + k < bytes.length && bytes[i + k]! >= low && bytes[i + k]! <= high; k++) {
      low = 0x80;
      high = 0xbf;
    }
    if (size > 0 && k === size) {
      whole++;
      let code = lead & (0x7f >> size);
      for (let j = 1; j < size; j++) code = (code << 6) | (bytes[i + j]! & 63);
      const char = String.fromCodePoint(code);
      if (size === 2 ? isUsual(char) : WIDE_TEXT.test(char)) usual++;
    } else if (size > 0 && i + k === bytes.length) cut = true;
    else broken++;
    i += k;
  }
  // A file that only ends inside a character: one other is too little, «Рік» in Windows-1251 reads so too.
  return whole > broken && whole > Number(cut) && usual * 2 > whole;
}

/**
 * One or two characters outside ASCII, none of them usual in any language here: «Ні» in Windows-1251 is also valid
 * UTF-8 (an archaic Greek letter), so strict UTF-8 alone is no proof.
 * U+FFFD has its own marks, and a currency sign is ordinary in a statement.
 */
export function isDoubtfulUtf8(text: string): boolean {
  const found = new Set<string>();
  for (const [c] of text.matchAll(/[^\0-\x7f\ufffd\p{Sc}]/gu)) {
    if (USUAL.has(c) || USUAL.has(c.toLowerCase()) || found.add(c).size > 2) return false;
  }
  return found.size > 0;
}

/** How well a reading fits the best language (higher is better); it only orders readings. */
export function score(evidence: Evidence, encoding: SingleByteEncoding): number {
  const list = chars(encoding);
  const fits = WEIGHTS.map((weights) =>
    evidence.count.reduce((sum, n, b) => {
      if (n === 0) return sum;
      const c = list[b]!;
      const weight = c.letter ? (weights.get(c.text) ?? -1) : signWeight(c.text);
      return sum + n * weight;
    }, 0),
  );
  // A capital right after a small letter is rare in names: KOI8 read as Windows-1251 and the like.
  const flips = evidence.contexts.filter((key) => {
    const [before, c] = [list[previousOf(key)]!, list[byteOf(key)]!];
    return before.lower && c.upper;
  });
  return Math.max(...fits) - flips.reduce((sum, key) => sum + evidence.count[byteOf(key)]!, 0);
}

/** Two readings give the same text. */
export function sameText(evidence: Evidence, a: SingleByteEncoding, b: SingleByteEncoding): boolean {
  const [left, right] = [codeTable(a), codeTable(b)];
  return evidence.count.every((n, byte) => n === 0 || left[byte] === right[byte]);
}

/** Signs outside ASCII a table may be divided by. */
const DELIMITERS = new Set(Array.from("¦│┃║¤"));

const FIGURE_SEPARATORS = new Set(Array.from(" .,-/'", (c) => c.charCodeAt(0)));
const MAX_WORDS = 20_000;
const WORD_BYTES = 64;
const isDigit = (b: number | undefined) => b !== undefined && b >= 48 && b <= 57;

function besideFigure(bytes: Uint8Array, from: number, step: 1 | -1, spaces: ReadonlySet<number>): boolean {
  for (let i = from, passed = 0; passed < 3; i += step, passed++) {
    if (isDigit(bytes[i])) return true;
    if (!FIGURE_SEPARATORS.has(bytes[i]!) && !spaces.has(bytes[i]!)) return false;
  }
  return false;
}

const namesFigure = (word: string): boolean => {
  const lower = word.toLowerCase();
  return monthNumber(lower) !== null || FIGURE_WORDS.some((start) => lower.startsWith(start));
};

/**
 * ENG-01 FR 3: whether numbers, dates or the delimiter depend on the choice between the chosen reading and the others.
 * Unsure means yes: a differing byte beside a figure; a differing sign that may divide cells or stands apart from any
 * word (a currency sign, a space, a minus); a differing word beside a figure that is a month or a currency in any
 * reading. A difference inside or at the edge of a name alone is about names.
 */
export function figuresDepend(
  bytes: Uint8Array,
  evidence: Evidence,
  chosen: SingleByteEncoding,
  others: readonly SingleByteEncoding[],
  /** The chosen text is none of these readings (UTF-8): every byte outside ASCII differs, and only figures and words count. */
  allDiffer = false,
): boolean {
  const readings = [chosen, ...others].map((encoding) => chars(encoding));
  const differs = new Uint8Array(256);
  for (let b = 128; b < 256; b++) {
    const text = readings[0]![b]!.text;
    if (evidence.count[b] !== 0 && (allDiffer || readings.some((list) => list[b]!.text !== text)))
      differs[b] = 1;
  }
  // A letter in any reading: «мая» is a word although the chosen reading prints «ма€».
  const letters = Uint8Array.from({ length: 256 }, (_, b) =>
    readings.some((list) => list[b]!.letter) ? 1 : 0,
  );
  const letter = (b: number) => letters[b] === 1;
  const decides = evidence.contexts.some((key) => {
    const [before, b, after] = [previousOf(key), byteOf(key), nextOf(key)];
    if (!differs[b]) return false;
    if (isDigit(before) || isDigit(after)) return true;
    if (allDiffer) return false;
    const signs = readings.map((list) => list[b]!).filter((c) => !c.letter);
    if (signs.some((c) => DELIMITERS.has(c.text))) return true;
    return signs.length > 0 && !readings[0]![before]!.letter && !readings[0]![after]!.letter;
  });
  if (decides) return true;
  // A no-break space is 0xA0 in Windows and ISO pages, 0xFF in DOS pages, 0xCA in Mac pages.
  const spaces = new Set(
    [0xa0, 0xca, 0xff].filter((b) => readings.some((list) => list[b]!.text === "\u00a0")),
  );
  const words = new Set<string>();
  for (let i = 0; i < bytes.length; i++) {
    if (!letter(bytes[i]!)) continue;
    let end = i;
    let changes = false;
    for (; end < bytes.length && letter(bytes[end]!); end++) if (differs[bytes[end]!]) changes = true;
    if (changes && (besideFigure(bytes, i - 1, -1, spaces) || besideFigure(bytes, end, 1, spaces))) {
      // Longer than a month or currency word with its neighbours: its beginning and its end are enough.
      for (const from of end - i > WORD_BYTES ? [i, end - WORD_BYTES] : [i]) {
        const word = String.fromCharCode(...bytes.subarray(from, Math.min(end, from + WORD_BYTES)));
        if (words.has(word)) continue;
        if (words.size === MAX_WORDS) return true;
        words.add(word);
        // «5 травня<NBSP>Shop»: that space is a letter in another reading, so each reading cuts its own words.
        const parts = (list: readonly Char[]) =>
          Array.from(word, (c) => list[c.charCodeAt(0)]!.text)
            .join("")
            .split(/[^\p{L}\p{M}]+/u);
        if (readings.some((list) => parts(list).some(namesFigure))) return true;
      }
    }
    i = end - 1;
  }
  return false;
}
