import { findHeaderRow, planFromSummaries, summarizeSheet } from "../domain/index.ts";
import { SHEET_NOTES_MAX_SHEETS } from "./sheet-notes.ts";
import { excelRows, excelSheetNames, rowsAsDelimited } from "./xlsx.ts";

/** The header of the column that carries the sheet's name (an account word of IMP-15 FR 1: the engine finds it by it). */
export const SHEET_ACCOUNT_HEADER = "Рахунок";

/**
 * IMP-15@main-flows FR 1 (#1723): a workbook with a sheet for each account as one table with an account column. Every
 * table of the sheet plan (sheets of years or months with the same columns are one table, empty or summary sheets are
 * skipped: FR 8) becomes the rows of an account named for its first sheet; the
 * account column is added after the last column, so the rest of the reading — the engine, the accounts step — is the
 * one for a table with an account column. Tables with different columns (#1730) are joined by the header names: a cell with no column in a sheet is empty.
 * Null — not this shape (one table, or a blank or repeated header name), the first sheet is read as before. A sheet is read, its rows kept and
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
  const columns: string[] = [];
  const out: { cells: Map<string, string>; account: string }[] = [];
  for (const table of plan.tables) {
    const account = table.sheets[0]!;
    for (const n of table.sheets) {
      const rows = byName.get(n)!.rows;
      const at = findHeaderRow(rows, 0);
      if (at === null) return null;
      const names = (rows[at] ?? []).map((c) => c.trim());
      // A blank or repeated header cannot be joined by its name: not this shape, the first sheet is read as before.
      if (names.some((c) => c === "" || c === SHEET_ACCOUNT_HEADER) || new Set(names).size !== names.length)
        return null;
      for (const c of names) if (!columns.includes(c)) columns.push(c);
      for (const row of rows.slice(at + 1)) {
        if (row.every((c) => c.trim() === "")) continue;
        out.push({ cells: new Map(names.map((c, i) => [c, row[i] ?? ""])), account });
      }
    }
  }
  const header = [...columns, SHEET_ACCOUNT_HEADER];
  return rowsAsDelimited([
    header,
    ...out.map((r) => [...columns.map((c) => r.cells.get(c) ?? ""), r.account]),
  ]);
}
