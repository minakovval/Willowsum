import { findHeaderRow, planFromSummaries, summarizeSheet } from "../domain/index.ts";
import { SHEET_NOTES_MAX_SHEETS } from "./sheet-notes.ts";
import { excelRows, excelSheetNames, rowsAsDelimited } from "./xlsx.ts";

/** The header of the column that carries the sheet's name (an account word of IMP-15 FR 1: the engine finds it by it). */
export const SHEET_ACCOUNT_HEADER = "Рахунок";

/**
 * IMP-15@main-flows FR 1 (#1723): a workbook with a sheet for each account as one table with an account column. Every
 * table of the sheet plan (sheets of years or months with the same columns are one table, empty or summary sheets are
 * skipped: FR 8) that has the same columns as the others becomes the rows of an account named for its first sheet; the
 * account column is added after the last column, so the rest of the reading — the engine, the accounts step — is the
 * one for a table with an account column. Null — not this shape (one table, or tables with different columns: which
 * one is the statement is the person's choice), the first sheet is read as before. A sheet is read, its rows kept and
 * let go with the table; the bound of the text is the CSV's.
 */
export function workbookAsDelimited(bytes: Uint8Array): Uint8Array | null {
  const names = excelSheetNames(bytes);
  if (names.length < 2 || names.length > SHEET_NOTES_MAX_SHEETS) return null;
  const read = names.map((name) => {
    const rows = excelRows(bytes, name);
    return { name, rows, summary: summarizeSheet({ name, rows }) };
  });
  const plan = planFromSummaries(read.map((s) => s.summary));
  if (plan.tables.length < 2) return null;
  const byName = new Map(read.map((s) => [s.name, s]));
  const signature = byName.get(plan.tables[0]!.sheets[0]!)!.summary.signature;
  if (signature === null) return null;
  const same = plan.tables.every((t) =>
    t.sheets.every((n) => byName.get(n)!.summary.signature === signature),
  );
  if (!same) return null;
  let header: string[] | null = null;
  const out: string[][] = [];
  for (const table of plan.tables) {
    const account = table.sheets[0]!;
    for (const n of table.sheets) {
      const rows = byName.get(n)!.rows;
      const at = findHeaderRow(rows, 0);
      if (at === null) return null;
      header ??= [...(rows[at] ?? []), SHEET_ACCOUNT_HEADER];
      const width = header.length - 1;
      for (const row of rows.slice(at + 1)) {
        if (row.every((c) => c.trim() === "")) continue;
        out.push([...Array.from({ length: width }, (_, i) => row[i] ?? ""), account]);
      }
    }
  }
  return header === null ? null : rowsAsDelimited([header, ...out]);
}
