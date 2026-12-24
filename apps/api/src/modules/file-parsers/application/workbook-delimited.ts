import { findHeaderRow, planFromSummaries, summarizeSheet, type StatementEvent } from "../domain/index.ts";
import { dayOf, monthOf, yearOf } from "../domain/date-parts.ts";
import { dateCell, numberCell } from "../domain/values.ts";
import { SHEET_NOTES_MAX_SHEETS } from "./sheet-notes.ts";
import { excelRows, excelSheetNames, rowsAsDelimited } from "./xlsx.ts";

/** The header of the column that carries the sheet's name (an account word of IMP-15 FR 1: the engine finds it by it). */
export const SHEET_ACCOUNT_HEADER = "Рахунок";

/** The statement's own reading of a sheet given as delimited text: its events (`readStatementFile`). */
export type SheetEvents = (delimited: Uint8Array) => readonly StatementEvent[];

/** A row with a date and no other digit is a summary's period or a print date; an operation also has an amount. */
const isPeriodLine = (row: readonly string[]): boolean =>
  row.some((c) => dateCell(c) !== null) && !row.some((c) => dateCell(c) === null && /\p{N}/u.test(c));

/**
 * A row with a date (also «20261001», or a day, a month and a year in three cells) and a number in another cell. Every
 * operation a reading can find is such a row, under any recipe (footer, filters, header row, locale), so the choice of
 * the sheet needs no recipe and is the same for every reader.
 */
function mayBeOperation(row: readonly string[]): boolean {
  const dated = row.map((c) => dateCell(c, { compact: true }) !== null);
  const numbers = row.filter((c, i) => !dated[i] && numberCell(c) !== null);
  if (dated.includes(true)) return numbers.length > 0;
  const days = numbers.filter((c) => dayOf(c) !== null).length;
  return (
    numbers.length >= 4 &&
    days >= 2 &&
    numbers.some((c) => monthOf(c) !== null) &&
    numbers.some((c) => yearOf(c) !== null)
  );
}

/**
 * IMP-15@main-flows FR 8 (#2294): the rows of the workbook's only table when it is not on the first sheet (a summary or
 * an empty sheet comes first) — the sheet `sheetNotes` calls skipped is then really the one not read. Null — read the
 * first sheet as before: the table is there, or the statement's own reading of it (`eventsOf`, without options) finds an
 * operation: a dated event with an amount, or with an amount it cannot read (not a period line).
 */
function onlyTableSheet(
  read: readonly { readonly name: string; readonly rows: string[][] }[],
  table: string | undefined,
  eventsOf: SheetEvents | undefined,
): Uint8Array | null {
  const first = read[0]!;
  const sheet = read.find((s) => s.name === table);
  if (!sheet || sheet === first || !eventsOf) return null;
  if (first.rows.some(mayBeOperation)) return null;
  const operation = eventsOf(rowsAsDelimited(first.rows)).some(
    (e) => e.date !== null && (e.legs[0]?.amount != null || !isPeriodLine(first.rows[e.row - 1] ?? [])),
  );
  return operation ? null : rowsAsDelimited(sheet.rows);
}

/**
 * IMP-15@main-flows FR 1 (#1723): a workbook with a sheet for each account as one table with an account column. Every
 * table of the sheet plan (sheets of years or months with the same columns are one table, empty or summary sheets are
 * skipped: FR 8) becomes the rows of an account named for its first sheet; the
 * account column is added after the last column, so the rest of the reading — the engine, the accounts step — is the
 * one for a table with an account column. Tables with different columns (#1730) are joined by the header names: a cell with no column in a sheet is empty.
 * Null — not this shape (one table on the first sheet, or a blank or repeated header name), the first sheet is read as before. A sheet is read, its rows kept and
 * let go with the table; the bound of the text is the CSV's.
 */
export function workbookAsDelimited(bytes: Uint8Array, eventsOf?: SheetEvents): Uint8Array | null {
  const names = excelSheetNames(bytes);
  if (names.length < 2 || names.length > SHEET_NOTES_MAX_SHEETS) return null;
  const read = names.map((name) => {
    const rows = excelRows(bytes, name);
    return { name, rows, summary: summarizeSheet({ name, rows }) };
  });
  const plan = planFromSummaries(read.map((s) => s.summary));
  // IMP-08@main-flows AC27: one table over several sheets (years or months with the same columns) is read whole too —
  // the rows of its sheets one after another, with no account column: it is one account.
  const joined = plan.tables.length === 1 && plan.tables[0]!.sheets.length > 1;
  // IMP-15@main-flows FR 8 (#2294): the only table of the workbook is read from the sheet it is on.
  if (plan.tables.length < 2 && !joined) return onlyTableSheet(read, plan.tables[0]?.sheets[0], eventsOf);
  const byName = new Map(read.map((s) => [s.name, s]));
  const columns: { key: string; label: string }[] = [];
  const out: { cells: Map<string, string>; account: string }[] = [];
  for (const table of plan.tables) {
    const account = table.sheets[0]!;
    for (const n of table.sheets) {
      const rows = byName.get(n)!.rows;
      const at = findHeaderRow(rows, 0);
      if (at === null) return null;
      const raw = (rows[at] ?? []).map((c) => c.trim());
      // The joined table adds no account column, so its own «Рахунок» column stays a column of the table.
      if (!joined && raw.includes(SHEET_ACCOUNT_HEADER)) return null;
      // A blank or repeated header is keyed by its name and its n-th occurrence, so equal headers still join column by column.
      const seen = new Map<string, number>();
      // Sheets of one joined table have the same header signature, column by column: join them by position, so
      // headers that differ only as the signature ignores (letter case, digits, currency codes) stay one column.
      const names = joined
        ? raw.map((_, i) => `${i}`)
        : raw.map((c) => {
            const k = seen.get(c) ?? 0;
            seen.set(c, k + 1);
            return k === 0 && c !== "" ? c : `${c}\u0000${k}`;
          });
      for (const [i, c] of names.entries())
        if (!columns.some((x) => x.key === c)) columns.push({ key: c, label: raw[i]! });
      for (const row of rows.slice(at + 1)) {
        if (row.every((c) => c.trim() === "")) continue;
        out.push({ cells: new Map(names.map((c, i) => [c, row[i] ?? ""])), account });
      }
    }
  }
  const own = (r: { account: string }) => (joined ? [] : [r.account]);
  const header = [...columns.map((c) => c.label), ...(joined ? [] : [SHEET_ACCOUNT_HEADER])];
  return rowsAsDelimited([
    header,
    ...out.map((r) => [...columns.map((c) => r.cells.get(c.key) ?? ""), ...own(r)]),
  ]);
}
