import { inflateRawSync } from "node:zlib";
import { Decimal } from "@willowsum/domain-kernel";
import { TABLE_LIMITS, TableLimitError } from "../domain/table.ts";
import { FileTooLargeError, READ_LIMITS } from "./read-limits.ts";

/**
 * IMP-01@PoC item 4: an XLSX book as a table on the server. The first sheet's cells become text — shared and inline
 * strings as they are, numbers as printed (at most 15 significant digits, so a float's noise is not a digit), dates
 * and times by the cell's number format — and are written as delimited text, so the one reader of the engine reads
 * a book like a CSV. Pure: no formula is evaluated (the cached value is the cell), no link or object is followed.
 * The book was checked before it was stored (file-storage: no external links, DOCTYPE, macros, ZIP bounds); here the
 * parts are still bounded, and what cannot be read throws (the parse is refused as damaged).
 */
const PART_MAX_BYTES = 200 * 1024 * 1024; // one part; below file-storage's FILE_LIMITS.zipUnpackedBytes (512 MiB for all parts), the parse's own bound
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;

export class ExcelReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExcelReadError";
  }
}

export const isExcelPackage = (bytes: Uint8Array): boolean => ZIP_MAGIC.every((b, i) => bytes[i] === b);

/** A part of a ZIP package: its declared unpacked size and its text, unpacked to at most `maxBytes`. */
interface PackagePart {
  readonly declaredBytes: number;
  text(maxBytes?: number): string;
}

/** Node's error for an inflated output past `maxOutputLength`. */
const isOutputTooLarge = (error: unknown): boolean =>
  error instanceof RangeError && (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE";

/** The parts of a ZIP package by name, read through its central directory. */
function parts(bytes: Uint8Array): Map<string, PackagePart> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let at = buf.length - 22; at >= Math.max(0, buf.length - 22 - 65_535); at--)
    // The same end record file-storage's inspection takes (its comment reaches the end of the file), so the parts read
    // here are the parts that were inspected; an earlier match inside a comment is not an end record.
    if (buf.readUInt32LE(at) === 0x06054b50 && at + 22 + buf.readUInt16LE(at + 20) === buf.length) {
      end = at;
      break;
    }
  if (end < 0) throw new ExcelReadError("no central directory");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const found = new Map<string, PackagePart>();
  for (let i = 0; i < count; i++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50)
      throw new ExcelReadError("central entry");
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const declaredBytes = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const skip = nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + skip;
    // Two parts of one name: which one is meant is not defined (the inspection refuses such a package too).
    if (found.has(name)) throw new ExcelReadError("duplicate part");
    found.set(name, {
      declaredBytes,
      text(maxBytes = PART_MAX_BYTES) {
        if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50)
          throw new ExcelReadError("local entry");
        const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const data = buf.subarray(from, from + size);
        if (method === 0) {
          if (data.length > maxBytes) throw new PartTooLargeError();
          return data.toString("utf8");
        }
        if (method !== 8) throw new ExcelReadError("compression");
        try {
          return inflateRawSync(data, { maxOutputLength: maxBytes }).toString("utf8");
        } catch (error) {
          if (isOutputTooLarge(error)) throw new PartTooLargeError();
          throw error;
        }
      },
    });
  }
  return found;
}

/** A part that unpacks past the bound it was read with. */
class PartTooLargeError extends Error {
  constructor() {
    super("part too large");
    this.name = "PartTooLargeError";
  }
}

/**
 * IMP-01@PoC FR 13: the shared strings part, bounded by `READ_LIMITS.sharedStringsBytes` — its declared size before it
 * is unpacked, its real size while it is unpacked (inflation stops at the cap). Over the cap the file is too large.
 */
function sharedStringsXml(part: PackagePart | undefined): string | undefined {
  if (part === undefined) return undefined;
  if (part.declaredBytes > READ_LIMITS.sharedStringsBytes) throw new FileTooLargeError();
  try {
    return part.text(READ_LIMITS.sharedStringsBytes);
  } catch (error) {
    if (error instanceof PartTooLargeError) throw new FileTooLargeError();
    throw error;
  }
}

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescape = (s: string): string =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) => {
    const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
    if (code !== null) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    return ENTITIES[name as string] ?? all;
  });

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? unescape(m[1]!) : null;
};

/** The text runs of a string item (`<si>` or `<is>`): every `<t>` without phonetic runs. */
const runsOf = (xml: string): string =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
    .map((m) => unescape(m[1]!))
    .join("");

/** The shared strings in order, taken one item at a time (no list of every match beside the list of strings). */
function sharedStrings(xml: string | undefined): string[] {
  const out: string[] = [];
  if (xml === undefined) return out;
  const item = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  for (let m = item.exec(xml); m !== null; m = item.exec(xml)) out.push(runsOf(m[1]!));
  return out;
}

const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36]);
const BUILTIN_DATES_2 = [45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58];
const isDateCode = (code: string): boolean =>
  /[dmyhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "").replace(/general/gi, ""));

/** The cell styles (`cellXfs`) that read as a date or a time, by index. */
function dateStyles(xml: string | undefined): ReadonlySet<number> {
  if (xml === undefined) return new Set();
  const custom = new Map(
    [...xml.matchAll(/<numFmt\b([^>]*?)\/?>/g)].map((m) => [
      Number(attr(m[1]!, "numFmtId")),
      attr(m[1]!, "formatCode") ?? "",
    ]),
  );
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? "";
  const out = new Set<number>();
  [...xfs.matchAll(/<xf\b([^>]*?)\/?>/g)].forEach((m, i) => {
    const id = Number(attr(m[1]!, "numFmtId") ?? 0);
    if (
      BUILTIN_DATES.has(id) ||
      BUILTIN_DATES_2.includes(id) ||
      (custom.has(id) && isDateCode(custom.get(id)!))
    )
      out.add(i);
  });
  return out;
}

const two = (n: number) => String(n).padStart(2, "0");

/** A serial date (1900 or 1904 system) as «YYYY-MM-DD», with «HH:MM:SS» when it has a time of day. */
function dateOf(serial: string, system1904: boolean): string | null {
  const v = Number(serial);
  if (!Number.isFinite(v) || v < 0 || v > 2_958_465) return null;
  const days = Math.floor(v);
  const seconds = Math.round((v - days) * 86_400);
  const ms = Date.UTC(1899, 11, 30) + (days + (system1904 ? 1462 : 0)) * 86_400_000;
  const d = new Date(ms);
  const date = `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
  const time = `${two(Math.floor(seconds / 3600) % 24)}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
  return seconds === 0 ? (days === 0 ? time : date) : days === 0 ? time : `${date} ${time}`;
}

const numberText = (v: string): string => {
  try {
    return new Decimal(v.trim()).toSignificantDigits(15).toFixed();
  } catch {
    return v;
  }
};

const columnOf = (ref: string): number => {
  let n = 0;
  for (const ch of /^[A-Z]+/.exec(ref)?.[0] ?? "") n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
};

/** The sheets of the workbook in their order: name and the part that holds the cells. */
function sheetsOf(read: (name: string) => string | undefined): { name: string; path: string }[] {
  const workbook = read("xl/workbook.xml");
  const rels = read("xl/_rels/workbook.xml.rels");
  if (!workbook || !rels) return [];
  const targets = [...rels.matchAll(/<Relationship\b([^>]*?)\/?>/g)].map((m) => ({
    id: attr(m[1]!, "Id"),
    target: attr(m[1]!, "Target"),
  }));
  const found: { name: string; path: string }[] = [];
  for (const m of workbook.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const rid = /\br:id="([^"]*)"/.exec(m[1]!)?.[1];
    const target = targets.find((t) => t.id === rid)?.target;
    if (target) found.push({ name: attr(m[1]!, "name") ?? "", path: target });
  }
  return found;
}

// ---------------------------------------------------------------- ODS

const ODS_MIME = "application/vnd.oasis.opendocument.spreadsheet";

/** IMP-01@import FR 10: an OpenDocument spreadsheet is read like a book; null — the package is not one. */
function odsContent(pkg: ReadonlyMap<string, PackagePart>): string | null {
  if (pkg.get("mimetype")?.text(200).trim() !== ODS_MIME) return null;
  const content = pkg.get("content.xml");
  if (!content) throw new ExcelReadError("content part");
  return content.text();
}

const odsSheets = (content: string): { name: string; xml: string }[] =>
  [...content.matchAll(/<table:table(?=[\s>])([^>]*)>([\s\S]*?)<\/table:table>/g)].map((m) => ({
    name: attr(m[1]!, "table:name") ?? "",
    xml: m[2]!,
  }));

/** The text of a cell's paragraphs; notes are not the cell's value. */
const odsText = (inner: string): string =>
  [
    ...inner
      .replace(/<office:annotation\b[\s\S]*?<\/office:annotation>/g, "")
      .matchAll(/<text:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/text:p>)/g),
  ]
    .map((p) =>
      unescape(
        (p[1] ?? "")
          .replace(/<text:s\b([^>]*?)\/>/g, (_, a: string) =>
            " ".repeat(Math.min(Number(attr(a, "text:c") ?? 1), 1000)),
          )
          .replace(/<text:(tab|line-break)\s*\/>/g, " ")
          .replace(/<[^>]*>/g, ""),
      ),
    )
    .join("\n");

/** The cached value of a cell; a formula is never evaluated. */
function odsValue(attrs: string, inner: string): string {
  const type = attr(attrs, "office:value-type");
  const value = attr(attrs, "office:value");
  if ((type === "float" || type === "currency" || type === "percentage") && value !== null)
    return numberText(value);
  const date = attr(attrs, "office:date-value");
  if (type === "date" && date !== null) return date.replace("T00:00:00", "").replace("T", " ");
  if (type === "boolean") return attr(attrs, "office:boolean-value") === "true" ? "TRUE" : "FALSE";
  return odsText(inner);
}

/** The rows of one sheet; repeated empty rows and cells are kept only when content follows them. */
function odsRows(content: string, sheet?: string): string[][] {
  const all = odsSheets(content);
  const chosen = sheet === undefined ? all[0] : all.find((s) => s.name === sheet);
  if (!chosen) throw new ExcelReadError(sheet === undefined ? "no first sheet" : "unknown sheet");
  const rows: string[][] = [];
  let skipped = 0;
  let records = 0;
  let cellCount = 0;
  let textBytes = 0;
  const repeat = (attrs: string, name: string) => {
    const n = Number(attr(attrs, name) ?? 1);
    if (!Number.isInteger(n) || n < 1) throw new ExcelReadError("repeat");
    return n;
  };
  for (const row of chosen.xml.matchAll(
    /<table:table-row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:table-row>)/g,
  )) {
    const cells: string[] = [];
    let blanks = 0;
    for (const c of (row[2] ?? "").matchAll(
      /<table:(?:covered-)?table-cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g,
    )) {
      const value = odsValue(c[1]!, c[2] ?? "");
      const times = repeat(c[1]!, "table:number-columns-repeated");
      if (value === "") {
        blanks += times;
        continue;
      }
      if (value.length > TABLE_LIMITS.maxCellChars)
        throw new TableLimitError("cell-length", TABLE_LIMITS.maxCellChars);
      if (cells.length + blanks + times > TABLE_LIMITS.maxColumns)
        throw new TableLimitError("columns", TABLE_LIMITS.maxColumns);
      textBytes += (Buffer.byteLength(value, "utf8") + 1) * times;
      for (; blanks > 0; blanks--) cells.push("");
      for (let i = 0; i < times; i++) cells.push(value);
    }
    const times = repeat(row[1]!, "table:number-rows-repeated");
    if (cells.length === 0) {
      skipped += times;
      continue;
    }
    if (rows.length + skipped + times > TABLE_LIMITS.maxLines)
      throw new TableLimitError("rows", TABLE_LIMITS.maxRows);
    records += times;
    if (records > TABLE_LIMITS.maxRows) throw new TableLimitError("rows", TABLE_LIMITS.maxRows);
    cellCount += cells.length * times;
    if (cellCount > TABLE_LIMITS.maxCells) throw new TableLimitError("cells", TABLE_LIMITS.maxCells);
    // The text of a repeated row counts each time (its first copy is counted above, cell by cell).
    textBytes += cells.reduce((n, v) => n + Buffer.byteLength(v, "utf8") + 1, 0) * (times - 1);
    if (textBytes > READ_LIMITS.fileBytes) throw new FileTooLargeError();
    for (; skipped > 0; skipped--) rows.push([]);
    for (let i = 0; i < times; i++) rows.push([...cells]);
  }
  return rows;
}

/** The names of the sheets of the workbook, in order (IMP-09@PoC FR 2: the choice of a sheet). */
export function excelSheetNames(bytes: Uint8Array): string[] {
  const pkg = parts(bytes);
  const ods = odsContent(pkg);
  if (ods !== null) return odsSheets(ods).map((s) => s.name);
  return sheetsOf((name) => pkg.get(name.replace(/^\//, ""))?.text()).map((s) => s.name);
}

/** The sheet `sheet` of the workbook (default: the first), as the rows of its cells (text). */
export function excelRows(bytes: Uint8Array, sheet?: string): string[][] {
  const pkg = parts(bytes);
  const ods = odsContent(pkg);
  if (ods !== null) return odsRows(ods, sheet);
  const read = (name: string) => pkg.get(name.replace(/^\//, ""))?.text();
  const workbook = read("xl/workbook.xml");
  const all = sheetsOf(read);
  const chosen = sheet === undefined ? all[0] : all.find((s) => s.name === sheet);
  const path = chosen?.path ?? null;
  if (!path) throw new ExcelReadError(sheet === undefined ? "no first sheet" : "unknown sheet");
  const sheetXml = read(path.startsWith("/") ? path : `xl/${path}`);
  if (sheetXml === undefined) throw new ExcelReadError("sheet part");
  const strings = sharedStrings(sharedStringsXml(pkg.get("xl/sharedStrings.xml")));
  const dates = dateStyles(read("xl/styles.xml"));
  const system1904 = /<workbookPr\b[^>]*date1904="(?:1|true)"/.test(workbook ?? "");
  const rows: string[][] = [];
  // The table's ceilings (domain/table.ts) are checked while the sheet is read, so a huge book is refused at the
  // ceiling and not after all of it is turned into rows.
  let records = 0;
  let cellCount = 0;
  // IMP-06@PoC FR 1: the sheet as text gets a CSV's limits, checked as shared strings are expanded (a cell of type
  // «s» refers to a shared string, so many cells may repeat one string): a cell at most `maxCellChars`, all cells
  // with their delimiters at most `READ_LIMITS.fileBytes` UTF-8 bytes (a CSV's bound is in bytes, not characters).
  let textBytes = 0;
  for (const row of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const at = Number(attr(row[1]!, "r") ?? rows.length + 1) - 1;
    if (!Number.isInteger(at) || at < 0 || at > 1_048_575) throw new ExcelReadError("row");
    const cells: string[] = [];
    let next = 0;
    for (const c of (row[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const col = attr(c[1]!, "r") ? columnOf(attr(c[1]!, "r")!) : next;
      if (col < 0 || col > 16_383) throw new ExcelReadError("column");
      if (col >= TABLE_LIMITS.maxColumns) throw new TableLimitError("columns", TABLE_LIMITS.maxColumns);
      const kind = attr(c[1]!, "t") ?? "n";
      const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(c[2] ?? "")?.[1];
      let value = "";
      if (kind === "inlineStr") value = runsOf(c[2] ?? "");
      else if (raw !== undefined && kind === "s") value = strings[Number(raw)] ?? "";
      else if (raw !== undefined && (kind === "str" || kind === "d")) value = unescape(raw);
      else if (raw !== undefined && kind === "b") value = raw === "1" ? "TRUE" : "FALSE";
      else if (raw !== undefined && kind === "n")
        value =
          (dates.has(Number(attr(c[1]!, "s") ?? 0)) ? dateOf(raw, system1904) : null) ?? numberText(raw);
      if (value.length > TABLE_LIMITS.maxCellChars)
        throw new TableLimitError("cell-length", TABLE_LIMITS.maxCellChars);
      textBytes += Buffer.byteLength(value, "utf8") + 1;
      if (textBytes > READ_LIMITS.fileBytes) throw new FileTooLargeError();
      while (cells.length < col) cells.push("");
      cells[col] = value;
      next = col + 1;
    }
    if (at >= TABLE_LIMITS.maxLines) throw new TableLimitError("rows", TABLE_LIMITS.maxRows);
    while (rows.length < at) rows.push([]);
    rows[at] = cells;
    if (cells.some((c) => c !== "") && ++records > TABLE_LIMITS.maxRows)
      throw new TableLimitError("rows", TABLE_LIMITS.maxRows);
    cellCount += Math.max(1, cells.length);
    if (cellCount > TABLE_LIMITS.maxCells) throw new TableLimitError("cells", TABLE_LIMITS.maxCells);
  }
  return rows;
}

const DELIMITER = ";";

/** The first sheet as delimited UTF-8 text the engine's reader takes (the delimiter and quotes are the CSV's). */
export function excelAsDelimited(bytes: Uint8Array): Uint8Array {
  return rowsAsDelimited(excelRows(bytes));
}

/** Rows of cells as delimited UTF-8 text the engine's reader takes. */
export function rowsAsDelimited(rows: readonly (readonly string[])[]): Uint8Array {
  const quote = (cell: string) => (/[;"\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);
  const text = rows.map((r) => r.map(quote).join(DELIMITER)).join("\r\n");
  const delimited = Buffer.from(text + "\r\n", "utf8");
  // Quotes doubled and empty cells filled in add to the text counted in `excelRows`: the bound is the CSV's, as written.
  if (delimited.length > READ_LIMITS.fileBytes) throw new FileTooLargeError();
  return delimited;
}
