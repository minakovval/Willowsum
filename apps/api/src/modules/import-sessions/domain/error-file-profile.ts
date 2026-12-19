import { ERROR_FILE_HEADER, ERROR_FILE_LOCALES } from "./error-file.ts";

/**
 * The built-in profile «Файл помилок» (IMP-14@import FR 4, FR 5): a corrected error file is recognised by its header and
 * read as an ordinary statement of five columns (date, amount, currency, description, balance); the batch id of its last
 * column says which batch it corrects. Pure: bytes in, bytes out; no value of a row is logged, thrown or kept here.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** The apostrophe the error file puts before a cell that starts with a formula character (NFR-15 item 19). */
const NEUTRALISED = /^'(?=[\t\r=+\-@]|\s*[=+\-@])/u;
const BOM = new RegExp("^\\uFEFF", "u");
const DELIMITERS = [",", ";"] as const;
/**
 * Columns of the error file: 0 row, 1 field, 2 code, 3 reason, 4 date, 5 amount, 6 currency, 7 description, 8 balance, then
 * (IMP-14@main-flows FR 1) account, category, note, tags, and the batch last. A file saved before those four has 10 columns.
 */
const COLUMNS_LEGACY = 10;
const COLUMNS = 14;
const WIDTHS = [COLUMNS_LEGACY, COLUMNS] as const;

/** The cells of a delimited text, RFC 4180 quoting; a quote that never closes ends the text (the row is cut, not guessed). */
function records(text: string, delimiter: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === delimiter) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((x) => x !== "")) out.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== "")) out.push(row);
  return out;
}

const fold = (cell: string): string => cell.normalize("NFKC").trim().toLocaleLowerCase("uk");

function isHeader(cells: readonly string[]): boolean {
  return ERROR_FILE_LOCALES.some((l) => {
    const header = ERROR_FILE_HEADER[l];
    const expected = cells.length === COLUMNS_LEGACY ? [...header.slice(0, 9), header.at(-1)!] : header;
    return (
      WIDTHS.includes(cells.length as 10 | 14) &&
      expected.length === cells.length &&
      expected.every((h, i) => fold(h) === fold(cells[i]!))
    );
  });
}

const quote = (value: string): string =>
  /[",\r\n;]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
const plain = (cell: string): string => cell.replace(NEUTRALISED, "");

export interface CorrectedErrorFile {
  /** The batch the file says it corrects: its id as the last column carries it; null — absent, malformed or ambiguous. */
  readonly batchId: string | null;
  /** The five columns the engine reads (date, amount, currency, description, balance), comma, UTF-8, CRLF. */
  readonly statement: Uint8Array;
}

/**
 * The file as the profile reads it, or null when its header is not the error file's (the file goes the ordinary way).
 * Rows of another width are cut or padded to the error file's; the service columns (row number, field, code, reason) and
 * the batch id are not part of the statement; the neutralising apostrophe is taken off.
 */
export function readCorrectedErrorFile(bytes: Uint8Array): CorrectedErrorFile | null {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(BOM, "");
  const first = text.split(/\r\n|\n|\r/u, 1)[0] ?? "";
  const delimiter = DELIMITERS.find((d) => isHeader(records(first, d)[0] ?? []));
  if (delimiter === undefined) return null;
  const [head, ...data] = records(text, delimiter);
  const width = head!.length;
  const ids = new Set<string>();
  const lines = ["Дата,Сума,Валюта,Опис,Залишок"];
  for (const r of data) {
    const cells = Array.from({ length: width }, (_, i) => r[i] ?? "");
    const id = cells[width - 1]!.trim().toLowerCase();
    if (id !== "") ids.add(id);
    lines.push([4, 5, 6, 7, 8].map((i) => quote(plain(cells[i]!))).join(","));
  }
  const only = ids.size === 1 ? [...ids][0]! : null;
  return {
    batchId: only !== null && UUID.test(only) ? only : null,
    statement: new TextEncoder().encode(lines.join("\r\n") + "\r\n"),
  };
}
