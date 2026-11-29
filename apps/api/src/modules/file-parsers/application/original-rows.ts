import { readDelimitedFile, type ReadOptions } from "./read-file.ts";

/**
 * A page of the original of a statement file as a grid of text (IMP-08@PoC FR 4, AC2, AC15: «оригінал» beside the
 * recognised rows, a table shown as a grid). The rows are the file's own lines as read (`readDelimitedFile`: the same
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
}

// C0 and C1 controls, the line and paragraph separators and the bidirectional marks and isolates.
function unsafe(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

function cellText(raw: string): string {
  const text = Array.from(raw, (ch) => (unsafe(ch.codePointAt(0)!) ? " " : ch)).join("");
  return text.length > ORIGINAL_LIMITS.cellChars ? `${text.slice(0, ORIGINAL_LIMITS.cellChars)}…` : text;
}

export function originalPage(bytes: Uint8Array, options: ReadOptions, page: number): OriginalPage {
  if (!Number.isInteger(page) || page < 1) throw new Error("page is a positive integer");
  const { rows, headerRow } = readDelimitedFile(bytes, options);
  const pages = Math.max(1, Math.ceil(rows.length / ORIGINAL_LIMITS.pageRows));
  const from = (page - 1) * ORIGINAL_LIMITS.pageRows;
  let width = 0;
  for (const r of rows) if (r.length > width) width = r.length;
  const columns = Math.min(width, ORIGINAL_LIMITS.columns);
  return {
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
