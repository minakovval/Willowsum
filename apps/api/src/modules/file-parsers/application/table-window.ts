import { excelRows, excelSheetNames, isExcelPackage } from "./xlsx.ts";

/**
 * IMP-09@PoC FR 2, FR 12: the raw table of a stored XLSX original for the rule editor — a window of the cells of one
 * sheet, as text. Read only and bounded: at most `TABLE_WINDOW_LIMITS.maxRows` rows a request (default `rows`), the first
 * `columns` columns, a cell cut at `cellChars` characters, control and direction characters replaced by a space. Rows are
 * numbered from 1 as in the sheet. A text file has no server window (EC1): the editor takes its table from the original
 * in the browser. Runs only in the isolated parse worker; holds the file's cells: never logged or audited.
 */
export const TABLE_WINDOW_LIMITS = { rows: 200, maxRows: 500, columns: 64, cellChars: 200 } as const;

export class NotASheetError extends Error {
  constructor() {
    super("not a workbook");
    this.name = "NotASheetError";
  }
}

export class UnknownSheetError extends Error {
  constructor() {
    super("unknown sheet");
    this.name = "UnknownSheetError";
  }
}

export interface TableWindowRequest {
  /** The sheet by name; omitted — the first. */
  readonly sheet?: string;
  /** 1-based first row of the window. */
  readonly from: number;
  /** Rows wanted; at most `TABLE_WINDOW_LIMITS.maxRows`. */
  readonly rows: number;
}

export interface TableWindow {
  readonly sheets: readonly string[];
  readonly sheet: string;
  /** Rows of the sheet up to its last one that holds a cell. */
  readonly totalRows: number;
  readonly from: number;
  /** Columns shown (≤ 64) and the widest row's width (more — the rest is cut). */
  readonly columns: number;
  readonly width: number;
  readonly rows: readonly { readonly row: number; readonly cells: readonly string[] }[];
}

const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

const cellText = (raw: string): string => {
  const text = raw.replace(UNSAFE, " ");
  return text.length <= TABLE_WINDOW_LIMITS.cellChars
    ? text
    : `${text.slice(0, TABLE_WINDOW_LIMITS.cellChars)}…`;
};

export function tableWindow(bytes: Uint8Array, request: TableWindowRequest): TableWindow {
  if (!Number.isInteger(request.from) || request.from < 1) throw new Error("from is a positive integer");
  if (!Number.isInteger(request.rows) || request.rows < 1 || request.rows > TABLE_WINDOW_LIMITS.maxRows)
    throw new Error("rows out of range");
  if (!isExcelPackage(bytes)) throw new NotASheetError();
  const sheets = excelSheetNames(bytes);
  const name = request.sheet ?? sheets[0];
  if (name === undefined || !sheets.includes(name)) throw new UnknownSheetError();
  const all = excelRows(bytes, name);
  let width = 0;
  for (const r of all) if (r.length > width) width = r.length;
  const columns = Math.min(width, TABLE_WINDOW_LIMITS.columns);
  const start = request.from - 1;
  return {
    sheets,
    sheet: name,
    totalRows: all.length,
    from: request.from,
    columns,
    width,
    rows: all.slice(start, start + request.rows).map((cells, i) => ({
      row: start + i + 1,
      cells: Array.from({ length: columns }, (_, c) => cellText(cells[c] ?? "")),
    })),
  };
}
