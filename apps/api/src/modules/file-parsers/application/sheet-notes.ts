import { planFromSummaries, summarizeSheet, type StatementChecks } from "../domain/index.ts";
import { TableLimitError } from "../domain/table.ts";
import { excelRows, excelSheetNames, isExcelPackage } from "./xlsx.ts";

/** Sheets of a workbook looked at for the card's note; a workbook with more is not explained (the cost is a read of each). */
export const SHEET_NOTES_MAX_SHEETS = 50;

/**
 * IMP-15@main-flows FR 8: the sheets of a workbook that are no accounts, with why (the explanation on the file's card).
 * Sheets of years or months with the same columns are one table — the later ones are `continuation`; a sheet with no
 * transaction (a summary, an empty one) is `no-transactions`. A sheet is read, summarised and let go one at a time, so
 * the rows of two sheets are never held together. Never throws for a workbook the table ceilings refuse: no note.
 */
export function sheetNotes(bytes: Uint8Array): NonNullable<StatementChecks["sheets"]> {
  if (!isExcelPackage(bytes)) return [];
  try {
    const names = excelSheetNames(bytes);
    if (names.length < 2 || names.length > SHEET_NOTES_MAX_SHEETS) return [];
    const plan = planFromSummaries(
      names.map((name) => summarizeSheet({ name, rows: excelRows(bytes, name) })),
    );
    return [
      ...plan.tables.flatMap((t) =>
        t.sheets.slice(1).map((sheet) => ({ sheet, reason: "continuation" as const })),
      ),
      ...plan.skipped,
    ];
  } catch (e) {
    if (e instanceof TableLimitError) return [];
    throw e;
  }
}
