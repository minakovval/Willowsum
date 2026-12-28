// The file's encoding and text (ENG-01 FR 1–FR 5, FR 7). Pure: bytes and the encoding the format declares in; the text
// with the basis of the choice, or a typed refusal with no part of the file, out.
import { TABLE_LIMITS } from "../../table.ts";
import {
  collectEvidence,
  figuresDepend,
  isAlive,
  isDamagedUtf8,
  isDoubtfulUtf8,
  isValid,
  sameText,
  score,
  type Evidence,
} from "./evidence.ts";
import {
  decodeSingleByte,
  SINGLE_BYTE_ENCODINGS,
  TEXT_ENCODINGS,
  type SingleByteEncoding,
  type TextEncoding,
} from "./tables.ts";

/** ENG-01 FR 7: the bytes of a file. */
export const MAX_TEXT_BYTES = 100 * 1024 * 1024;

export type TextRefusal =
  | "unsupported-encoding"
  | "too-large"
  | "too-many-rows"
  | "too-many-columns"
  | "too-many-cells"
  | "cell-too-long"
  /** For the worker that owns the emergency timer: «розбір тривав надто довго». */
  | "timeout";

/** «доказ», «сильний знак», «не з'ясовано» (the card's open field). */
export type TextBasis = "proof" | "strong" | "open";

export interface FileText {
  readonly kind: "text";
  /** The source text; numbers, dates and headers read `stripInvisible` of a cell. */
  readonly text: string;
  readonly encoding: TextEncoding;
  readonly basis: TextBasis;
  /** Living readings with another text, the best first, one per text. */
  readonly alternatives: readonly SingleByteEncoding[];
  /** The file mark «назви прочитано як <кодування>» with the action «Змінити»; no card for it. */
  readonly namesReadAs: TextEncoding | null;
  /** The chosen encoding is not the declared one. */
  readonly contradictsDeclared: boolean;
  /** Lines (from 1) with U+FFFD: a mark on the row, no question. */
  readonly replacementLines: readonly number[];
}

export type TextReading = FileText | { readonly kind: "refused"; readonly reason: TextRefusal };

/** The ceilings of the table (FR 7), for the part that knows rows and columns. */
export function tableRefusal(size: { rows: number; columns: number; cells: number }): TextRefusal | null {
  if (size.rows > TABLE_LIMITS.maxRows) return "too-many-rows";
  if (size.columns > TABLE_LIMITS.maxColumns) return "too-many-columns";
  return size.cells > TABLE_LIMITS.maxCells ? "too-many-cells" : null;
}

const SAMPLE = 64 * 1024;

/** UTF-32 (by its mark or three zero bytes of four) and EBCDIC (its space and digits, none of ASCII's). */
function isKnownUnsupported(bytes: Uint8Array): boolean {
  const [a, b, c, d] = bytes;
  if (a === 0 && b === 0 && c === 0xfe && d === 0xff) return true;
  if (a === 0xff && b === 0xfe && c === 0 && d === 0) return true;
  const sample = bytes.subarray(0, SAMPLE);
  const count = new Uint32Array(256);
  for (const byte of sample) count[byte]!++;
  const share = (from: number, to: number) =>
    count.subarray(from, to + 1).reduce((s, n) => s + n, 0) / sample.length;
  if (
    share(0x20, 0x20) + share(0x30, 0x39) < 0.005 &&
    share(0x40, 0x40) >= 0.05 &&
    share(0xf0, 0xf9) >= 0.01
  ) {
    return true;
  }
  if (bytes.length % 4 !== 0 || share(0, 0) < 0.5) return false;
  const quads = sample.length >> 2;
  let little = 0;
  let big = 0;
  for (let i = 0; i < quads * 4; i += 4) {
    if (sample[i + 2] === 0 && sample[i + 3] === 0) little++;
    if (sample[i] === 0 && sample[i + 1] === 0) big++;
  }
  return Math.max(little, big) >= 0.95 * quads;
}

function bomOf(bytes: Uint8Array): "utf-8" | "utf-16le" | "utf-16be" | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  return bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
}

/** UTF-16 without a mark: zero bytes, mostly on even or on odd places. */
function unmarkedUtf16(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  let even = 0;
  let odd = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0) continue;
    if (i % 2 === 0) even++;
    else odd++;
  }
  const zeros = even + odd;
  // One zero byte is a stray one as often as half a character: such a file is read as it stands, with a question.
  if (zeros < 2 || bytes.length % 2 !== 0 || zeros < bytes.length / 20) return null;
  if (odd >= 0.9 * zeros) return "utf-16le";
  return even >= 0.9 * zeros ? "utf-16be" : null;
}

function strict(bytes: Uint8Array, encoding: "utf-8" | "utf-16le" | "utf-16be"): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Names a format may declare, beside our own. */
const ALIASES: Readonly<Record<string, TextEncoding | "utf-16" | "ascii">> = {
  utf8: "utf-8",
  "utf-16": "utf-16",
  "us-ascii": "ascii",
  ascii: "ascii",
  latin1: "iso-8859-1",
  cp1250: "windows-1250",
  cp1251: "windows-1251",
  cp1252: "windows-1252",
  cp1253: "windows-1253",
  cp1254: "windows-1254",
  cp1257: "windows-1257",
  ibm437: "cp437",
  ibm850: "cp850",
  ibm852: "cp852",
  ibm866: "cp866",
  macintosh: "mac-roman",
  "x-mac-ce": "mac-centraleurope",
  "x-mac-cyrillic": "mac-cyrillic",
};

type Declared = TextEncoding | "utf-16" | "ascii" | "unknown" | null;

function declaredAs(label: string | null | undefined): Declared {
  if (!label) return null;
  const name = label.trim().toLowerCase();
  return (
    TEXT_ENCODINGS.find((encoding) => encoding === name) ??
    (Object.hasOwn(ALIASES, name) ? ALIASES[name]! : "unknown")
  );
}

/** Which reading goes first among equal scores: the common pages of Europe and the USA, then the order of FR 2. */
const PREFERRED: readonly SingleByteEncoding[] = ["windows-1252", "windows-1251", "windows-1250"];
const ORDER = [...new Set<SingleByteEncoding>([...PREFERRED, ...SINGLE_BYTE_ENCODINGS])];

interface Choice {
  readonly encoding: SingleByteEncoding;
  readonly basis: TextBasis;
  readonly alternatives: readonly SingleByteEncoding[];
  readonly named: boolean;
}

/** ENG-01 FR 3, FR 4 over the single-byte readings. */
function choose(bytes: Uint8Array, evidence: Evidence, declared: Declared): Choice {
  const scores = new Map(
    ORDER.filter((encoding) => isValid(evidence, encoding)).map((e) => [e, score(evidence, e)]),
  );
  // Stable: equal scores keep ORDER. CP437 has text for every byte, so the list is never empty.
  const ranked = [...scores.keys()].sort((a, b) => scores.get(b)! - scores.get(a)!);
  const alive = ranked.filter((encoding) => isAlive(evidence, encoding));
  const stated = alive.find((encoding) => encoding === declared);
  const encoding = stated ?? alive[0] ?? ranked[0]!;
  const alternatives: SingleByteEncoding[] = [];
  for (const other of alive) {
    if ([encoding, ...alternatives].every((taken) => !sameText(evidence, taken, other)))
      alternatives.push(other);
  }
  // Nothing lives, or a dead reading fits far better than every living one (a typo killed it): a person decides.
  const unsure = alive.length === 0 || (!stated && scores.get(ranked[0]!)! > scores.get(encoding)!);
  if (unsure || (alternatives.length > 0 && figuresDepend(bytes, evidence, encoding, alternatives))) {
    return { encoding, basis: "open", alternatives, named: false };
  }
  // What the format declares needs no mark, unless statistics prefer another living text.
  if (stated && sameText(evidence, stated, alive[0]!)) {
    return { encoding, basis: "strong", alternatives, named: false };
  }
  const named = alternatives.length > 0;
  return { encoding, basis: named ? "strong" : "proof", alternatives, named };
}

/** No more lines than a table may have: a longer file is refused. */
function replacementLines(text: string): number[] {
  const lines: number[] = [];
  const last = text.lastIndexOf("\ufffd");
  let line = 1;
  for (let i = 0; i <= last && lines.length < TABLE_LIMITS.maxLines; i++) {
    const code = text.charCodeAt(i);
    if (code === 0xfffd) {
      if (lines.at(-1) !== line) lines.push(line);
    } else if (code === 10 || (code === 13 && text.charCodeAt(i + 1) !== 10)) line++;
  }
  return lines;
}

/** The DOS end-of-file byte 0x1A: one at the very end is no part of the text; any other is a control character. */
export const withoutEndMark = (text: string): string =>
  text.endsWith("\x1a") && !text.endsWith("\x1a\x1a") ? text.slice(0, -1) : text;

/** FR 3: a control character is no text, in any encoding: a cut UTF-16 file leaves zero bytes, for one. */
const CONTROL = /[^\P{Cc}\t\n\r]/u;

function result(
  decoded: string,
  encoding: TextEncoding,
  declared: Declared,
  rest: Partial<FileText> = {},
): FileText {
  const text = withoutEndMark(decoded);
  return {
    kind: "text",
    text,
    encoding,
    basis: "proof",
    alternatives: [],
    namesReadAs: null,
    contradictsDeclared:
      declared !== null && declared !== encoding && !(declared === "utf-16" && encoding.startsWith("utf-16")),
    replacementLines: replacementLines(text),
    ...rest,
    ...(CONTROL.test(text) ? { basis: "open", namesReadAs: null } : {}),
  };
}

/** FR 1 keeps UTF-8; FR 3 offers the living single-byte readings beside it with the names mark. */
function doubtful(bytes: Uint8Array): Partial<FileText> {
  const evidence = collectEvidence(bytes);
  const { encoding, alternatives } = choose(bytes, evidence, null);
  const readings = [encoding, ...alternatives];
  return figuresDepend(bytes, evidence, encoding, alternatives, true)
    ? { basis: "open", alternatives: readings }
    : { basis: "strong", namesReadAs: "utf-8", alternatives: readings };
}

/** The text of a file, in the order of FR 1: mark, UTF-16 by zeros, strict UTF-8, the declared encoding, statistics. */
export function readText(bytes: Uint8Array, options: { declared?: string | null } = {}): TextReading {
  if (bytes.length > MAX_TEXT_BYTES) return { kind: "refused", reason: "too-large" };
  if (isKnownUnsupported(bytes)) return { kind: "refused", reason: "unsupported-encoding" };
  const declared = declaredAs(options.declared);
  const bom = bomOf(bytes);
  if (bom) return result(new TextDecoder(bom).decode(bytes), bom, declared);
  const wide = unmarkedUtf16(bytes);
  const wideText = wide && strict(bytes, wide);
  if (wide && wideText !== null) return result(wideText, wide, declared);
  const utf8 = strict(bytes, "utf-8");
  if (utf8 !== null) {
    // ASCII reads the same in every ASCII-based encoding: the declared one is not contradicted.
    const ascii = !bytes.some((b) => b > 127);
    const same = ascii && declared !== null && declared !== "unknown" && !declared.startsWith("utf-16");
    const doubt = isDoubtfulUtf8(utf8) ? doubtful(bytes) : {};
    return result(utf8, "utf-8", declared, {
      ...(same ? { contradictsDeclared: false } : {}),
      ...doubt,
    });
  }
  const evidence = collectEvidence(bytes);
  const { encoding, basis, alternatives, named } = choose(bytes, evidence, declared);
  // FR 3: one stray byte must not turn the whole file into another page unasked: UTF-8 with U+FFFD is offered first.
  if (isDamagedUtf8(bytes)) {
    return result(new TextDecoder("utf-8").decode(bytes), "utf-8", declared, {
      basis: "open",
      alternatives: [encoding, ...alternatives],
    });
  }
  return result(decodeSingleByte(bytes, encoding), encoding, declared, {
    basis,
    alternatives,
    namesReadAs: named ? encoding : null,
  });
}
