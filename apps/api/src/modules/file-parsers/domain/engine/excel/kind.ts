// The type of a file by its content, never by its name (IMP-01@engine FR 1, ENG-13 FR 5).
import { MAX_TEXT_BYTES } from "../text/read-text.ts";
import { isZip, openPackage, type Unzip } from "./package.ts";
import { refused, type BookRefusal, type Refused } from "./refusal.ts";
import { findWorkbook } from "./workbook.ts";

/** «text»: for `readText`, which has its own refusals. */
export type FileKind = { readonly kind: "text" } | { readonly kind: "book" } | Refused;

const refusedAs = (reason: BookRefusal): Refused => ({ kind: "refused", reason });

const startsWith = (bytes: Uint8Array, ...head: number[]): boolean =>
  head.every((byte, i) => bytes[i] === byte);

const ascii = (bytes: Uint8Array, from: number, to: number): string =>
  String.fromCharCode(...bytes.subarray(from, to));

/**
 * A compound file: old Excel, or an encrypted XLSX. The directory entries of its streams lie on 128-byte places, so
 * they are found without walking the sector chains.
 */
function compoundKind(bytes: Uint8Array): Refused {
  const names = new Set<string>();
  for (let at = 512; at + 128 <= bytes.length; at += 128) {
    const length = bytes[at + 64]!;
    if (bytes[at + 66] !== 2 || bytes[at + 65] !== 0 || length < 2 || length > 64 || length % 2 !== 0)
      continue;
    names.add(new TextDecoder("utf-16le").decode(bytes.subarray(at, at + length - 2)).toLowerCase());
  }
  if (names.has("encryptedpackage")) return refusedAs("password-protected");
  return refusedAs(names.has("workbook") || names.has("book") ? "old-excel" : "unsupported-content");
}

/** The first record of a BIFF stream without a container: BOF of Excel 2, 3, 4 or later. */
const isBareBiff = (bytes: Uint8Array): boolean =>
  bytes[0] === 0x09 &&
  [0x00, 0x02, 0x04, 0x08].includes(bytes[1]!) &&
  [4, 6, 8, 16].includes(bytes[2]!) &&
  bytes[3] === 0;

const isBinaryFormat = (bytes: Uint8Array): boolean =>
  startsWith(bytes, 0x1f, 0x8b) ||
  startsWith(bytes, 0x89, 0x50, 0x4e, 0x47) ||
  startsWith(bytes, 0xff, 0xd8, 0xff) ||
  startsWith(bytes, 0x49, 0x49, 0x2a, 0x00) ||
  startsWith(bytes, 0x4d, 0x4d, 0x00, 0x2a) ||
  /^(?:%PDF-|GIF8[79]a)/.test(ascii(bytes, 0, 6)) ||
  (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") ||
  // MP4 and HEIC: the first box is small, so its length starts with zeros.
  (startsWith(bytes, 0, 0) && ascii(bytes, 4, 8) === "ftyp") ||
  // BMP: «BM» alone may start a text; its two reserved words are zero.
  (ascii(bytes, 0, 2) === "BM" && startsWith(bytes.subarray(6), 0, 0, 0, 0));

/** The text of the start, in the encoding its mark or zero bytes show: enough to see tags. */
function textOf(bytes: Uint8Array): string {
  const wide = startsWith(bytes, 0xff, 0xfe) || (bytes[0] !== 0 && bytes[1] === 0);
  const big = startsWith(bytes, 0xfe, 0xff) || (bytes[0] === 0 && bytes[1] !== 0);
  return new TextDecoder(wide ? "utf-16le" : big ? "utf-16be" : "utf-8").decode(bytes);
}

/** Where the first element starts: blanks, comments, processing instructions and a doctype are passed. */
function firstElement(text: string): string {
  let at = 0;
  for (;;) {
    while (/\s/.test(text[at] ?? "")) at++;
    const end = text.startsWith("<!--", at) ? "-->" : text.startsWith("<?", at) ? "?>" : null;
    if (end === null && !/^<!doctype/i.test(text.slice(at, at + 9))) return text.slice(at, at + 64);
    if (end === null && /^<!doctype\s+html/i.test(text.slice(at, at + 64))) return "<html>";
    const found = text.indexOf(end ?? ">", at + 2);
    if (found < 0) return "";
    at = found + (end ?? ">").length;
  }
}

const HTML_TAG = /^<(?:html|head|body|table|meta|style|script|title|div)[\s/>]/i;
const EXCEL_2003 = /^<(?:\w+:)?Workbook[\s/>]/;

/** A web page saved as a spreadsheet, an MHTML one too, or Excel 2003 XML. */
function markupKind(bytes: Uint8Array): Refused | null {
  if (bytes.length > MAX_TEXT_BYTES) return null;
  const head = textOf(bytes.subarray(0, 4_096)).trimStart();
  if (/^MIME-Version:/i.test(head)) {
    return /multipart\/related/i.test(head) ? refusedAs("web-page") : null;
  }
  // Only a file that starts with a tag, or with more blanks than were looked at, is read further.
  if (head !== "" && !head.startsWith("<")) return null;
  const element = firstElement(textOf(bytes));
  if (HTML_TAG.test(element)) return refusedAs("web-page");
  return EXCEL_2003.test(element) ? refusedAs("unsupported-content") : null;
}

/** Never throws; a refusal is returned, so one bad file does not stop a batch (IMP-01@engine AC 1). */
export function fileKind(bytes: Uint8Array, unzip: Unzip): FileKind {
  try {
    if (isZip(bytes)) {
      return findWorkbook(openPackage(bytes, unzip)) ? { kind: "book" } : refusedAs("unsupported-content");
    }
    if (startsWith(bytes, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return compoundKind(bytes);
    if (isBareBiff(bytes)) return refusedAs("old-excel");
    if (isBinaryFormat(bytes)) return refusedAs("unsupported-content");
    return markupKind(bytes) ?? { kind: "text" };
  } catch (error) {
    return refused(error);
  }
}
