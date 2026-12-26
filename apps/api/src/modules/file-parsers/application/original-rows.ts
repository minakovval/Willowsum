import { readStatementFile } from "./parse-statement.ts";
import type { ReadOptions } from "./read-file.ts";
import { SHEET_ACCOUNT_HEADER } from "./workbook-delimited.ts";
import { excelRows, excelSheetNames, isExcelPackage } from "./xlsx.ts";

/**
 * A page of the original of a statement file as a grid of text (IMP-08@PoC FR 4, AC2, AC15: «оригінал» beside the
 * recognised rows, a table shown as a grid). The rows are the file's own lines as read (`readStatementFile`: the same
 * ones the events number from 1), the cells as text — never the bytes, never a formula's result. Bounded: a page of
 * `ORIGINAL_LIMITS.pageRows` rows, the first `columns` columns, a cell cut at `cellChars` characters, control and
 * direction characters replaced by a space. Runs only in the isolated parse worker (#607 item 3). Holds the file's
 * cells: never logged or audited.
 */
export const ORIGINAL_LIMITS = { pageRows: 50, columns: 40, cellChars: 120 } as const;

export interface OriginalRow {
  /** 1-based, as in the events and the analysis. */
  readonly row: number;
  readonly cells: readonly string[];
}

export interface OriginalPage {
  /** 1-based; a page past the end has no rows. */
  readonly page: number;
  readonly pages: number;
  /** Lines of the file. */
  readonly lines: number;
  /** 1-based header row of the table; null — none found. */
  readonly headerRow: number | null;
  /** Columns shown (≤ `ORIGINAL_LIMITS.columns`) and the widest row's width (more — the rest is cut). */
  readonly columns: number;
  readonly width: number;
  readonly rows: readonly OriginalRow[];
  /** The rows are not the file's own lines (a book of several sheets): their numbers are not the file's. */
  readonly rebuilt?: true;
  /** The column (from 0) the reading added with the sheet's name; the file has no such column. */
  readonly sheetColumn?: number;
}

// Controls (C0, C1), format characters (bidirectional marks and isolates, zero-width joiners and spaces, the soft
// hyphen, the BOM) and the line and paragraph separators: a blank, so no glyph hides between the groups of a number
// and the mask sees them as one.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
// Combining marks on a digit (an invisible grapheme joiner, a variation selector) would split a number the same way.
const MARKED_DIGIT = /(?<=[\d\uff10-\uff19])\p{M}+/gu;
// The digits a cut leaves at the end of a cell: a number cut in the middle is too short for the mask, so they go.
const CUT_NUMBER = /[\d\uff10-\uff19](?:[\s.-]{0,2}[\d\uff10-\uff19])*[\s.-]*$/u;

/** A cell as text, safe for the mask: blanked controls, no marks on digits, cut at `chars` without a cut number. */
export function cellText(raw: string, chars: number = ORIGINAL_LIMITS.cellChars): string {
  const text = raw.replace(UNSAFE, " ").replace(MARKED_DIGIT, "");
  if (text.length <= chars) return text;
  return `${text.slice(0, chars).replace(CUT_NUMBER, "")}…`;
}

export function originalPage(bytes: Uint8Array, options: ReadOptions, page: number): OriginalPage {
  if (!Number.isInteger(page) || page < 1) throw new Error("page is a positive integer");
  const { rows, headerRow } = readStatementFile(bytes, options);
  const pages = Math.max(1, Math.ceil(rows.length / ORIGINAL_LIMITS.pageRows));
  const from = (page - 1) * ORIGINAL_LIMITS.pageRows;
  let width = 0;
  for (const r of rows) if (r.length > width) width = r.length;
  const columns = Math.min(width, ORIGINAL_LIMITS.columns);
  const sheets = isExcelPackage(bytes) ? excelSheetNames(bytes) : [];
  // A sheet for each account (`workbookAsDelimited`): the last column holds the sheet's name in every row.
  const added =
    sheets.length > 1 &&
    rows[0]?.at(-1) === SHEET_ACCOUNT_HEADER &&
    rows.slice(1).every((r) => sheets.includes(r.at(-1) ?? ""));
  // The first sheet read as it is (the others are empty or notes) keeps its own row numbers.
  const first = sheets.length > 1 && !added ? excelRows(bytes) : [];
  const ownRows = rows
    .slice(from, from + ORIGINAL_LIMITS.pageRows)
    .every((r, i) =>
      Array.from({ length: Math.max(r.length, first[from + i]?.length ?? 0) }).every(
        (_, c) => (r[c] ?? "").trim() === (first[from + i]?.[c] ?? "").trim(),
      ),
    );
  return {
    ...(sheets.length > 1 && !ownRows ? { rebuilt: true as const } : {}),
    ...(added ? { sheetColumn: width - 1 } : {}),
    page,
    pages,
    lines: rows.length,
    headerRow: headerRow === null ? null : headerRow + 1,
    columns,
    width,
    rows: rows.slice(from, from + ORIGINAL_LIMITS.pageRows).map((cells, i) => ({
      row: from + i + 1,
      cells: Array.from({ length: columns }, (_, c) => cellText(cells[c] ?? "")),
    })),
  };
}
