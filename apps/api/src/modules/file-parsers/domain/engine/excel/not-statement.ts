// A file whose tables show it is no statement (IMP-01@engine FR 2), of any format: a code, the person's text comes with
// the screen. A refused statement is worse than a question, so every doubt means no refusal.
import type { FoundTable } from "../table/find.ts";
import { wordingOf } from "../table/totals.ts";
import { looksLikeData, looksUnsplit, valueShape } from "../table/values.ts";
import type { UnvaluedCell } from "../ledger.ts";

export type NotStatement = "investment-without-money" | "loan-schedule" | "no-transactions";

const QUANTITY =
  /(?<!\p{L})(?:quantity|qty|shares|units|кількість|к-сть|ilość|anzahl|stück|quantité|cantidad)(?!\p{L})/iu;
/** Any of these may head money, so none of them may stand in a file refused for having none. */
const MONEY =
  /dividend|coupon|дивіденд|купон|amount|sum|total|value|price|cost|proceeds|fee|commission|cash|debit|credit|balance|paid|payment|currency|net|gross|tax|сум|ціна|варт|дебет|кредит|залиш|коміс|плат|валют|kwota|wartość|cena|betrag|preis|wert|montant|prix|importe|precio/i;
/** What a cash row drawn into a table of quantities is called; a security may be named «Netflix» or «Total Market». */
const CASH_ROW =
  /(?<!\p{L})(?:dividend|coupon|interest|cash|balance|fees?(?!\p{L})|commission|tax(?:es)?(?!\p{L})|дивіденд|купон|відсотк|залиш|коміс|подат)/iu;
const MONEY_SIGN = /\p{Sc}|(?<!\p{L})(?:USD|EUR|UAH|GBP|CHF|PLN|грн|гривень|zł|kč|kr|ft|lei)(?!\p{L})/iu;

const PRINCIPAL = /principal|тіл[оа] (?:кредиту|позики)|основн\p{L}{0,8} (?:борг|сум)|kapitał|tilgung/iu;
const INTEREST = /interest|відсотк|процент|odsetk|zins/iu;
const DEBT_LEFT =
  /(?:remaining|outstanding) (?:principal|debt|balance|loan)|(?:principal|debt|loan) (?:remaining|outstanding)|залиш\p{L}{0,8} (?:боргу|заборгованості|кредиту|тіла)|restschuld|pozostało do spłaty/iu;
/** A statement of a loan account names who and what; a schedule does not. */
const NARRATIVE =
  /operation|transaction|type|операц|транзакц|тип|status|статус|description|details|payee|merchant|counterparty|narrative|reference|опис|призначення|контрагент|деталі|opis|verwendungszweck/iu;

type Cells = readonly (readonly string[])[];

/** The header text of each column, its header lines joined. */
function headingsOf(table: FoundTable, cells: Cells): string[] {
  const lines = new Set(table.headerRecords.slice(0, 3));
  return Array.from({ length: table.columns }, (_, column) =>
    [...lines]
      .map((line) => cells[line]![column] ?? "")
      .join(" ")
      .trim(),
  );
}

function hasNoMoney(table: FoundTable, cells: Cells): boolean {
  const headings = headingsOf(table, cells);
  const quantity = headings.findIndex((heading) => QUANTITY.test(heading) && !MONEY.test(heading));
  if (quantity < 0) return false;
  // No other column of figures, whatever its heading, and no money sign in any cell.
  if (table.shapes.some((shape, column) => column !== quantity && shape.figure + shape.currency > 0))
    return false;
  if (headings.some((heading) => MONEY.test(heading) || MONEY_SIGN.test(heading))) return false;
  for (let i = table.firstRecord; i <= table.lastRecord; i++) {
    if (cells[i]!.some((cell) => MONEY_SIGN.test(cell))) return false;
  }
  return true;
}

/**
 * Cash rows of a broker stand beside the table of quantities, or are drawn into it: those files are read (ENG-06 FR 10).
 */
function hasMoneyBeside(
  cells: Cells,
  tables: readonly FoundTable[],
  unvalued: UnvaluedCell | undefined,
): boolean {
  const headers = new Set<number>();
  // Marked once: asking every table about every record would cost their product.
  const inTable = new Set<number>();
  for (const table of tables) {
    for (const line of table.headerRecords) headers.add(line);
    for (let i = table.firstRecord; i <= table.lastRecord; i++) inTable.add(i);
  }
  return cells.some(
    (record, i) =>
      !headers.has(i) &&
      ((!inTable.has(i) && mayHoldFigures(record)) ||
        record.some((cell) => MONEY_SIGN.test(cell)) ||
        // A formula without a stored value may be a sum.
        (unvalued !== undefined && record.some((_, column) => unvalued(i, column))) ||
        (record.some((cell) => (inTable.has(i) ? CASH_ROW : MONEY).test(cell)) &&
          record.some((cell) => /\d/.test(cell)))),
  );
}

function isSchedule(table: FoundTable, cells: Cells): boolean {
  const headings = headingsOf(table, cells);
  const has = (word: RegExp) => headings.some((heading) => word.test(heading));
  return has(PRINCIPAL) && has(INTEREST) && has(DEBT_LEFT) && !has(NARRATIVE);
}

/** Whether a record outside every table could still be an operation or a balance. */
function mayHoldFigures(record: readonly string[]): boolean {
  if (record.filter((cell) => /\d/.test(cell)).length > 1) return true;
  const words = (cell: string) =>
    cell.replace(/(?<!\p{L})(?:грн|uah|usd|eur|gbp|pln|chf|zł)(?!\p{L})|[\d.,:+\-\s\p{Sc}]+/giu, " ");
  if (record.some((cell) => wordingOf(words(cell)) === "balance") && record.some((cell) => /\d/.test(cell)))
    return true;
  if (looksUnsplit(record)) return true;
  const filled = record.filter((cell) => valueShape(cell) !== "empty");
  // One line that was not split, with a date and a figure in it.
  return filled.length === 1 && /\d\D+\d/.test(filled[0]!) && looksLikeData(filled);
}

/**
 * `cells` and `tables` as `findSheetTables` or `findTables` gave them; `unvalued` as `buildLedger` takes it, for a book.
 */
export function notStatement(
  cells: Cells,
  tables: readonly FoundTable[],
  unvalued?: UnvaluedCell,
): NotStatement | null {
  if (tables.length === 0) {
    const mayBeOperation = (record: readonly string[], i: number) =>
      mayHoldFigures(record) || (unvalued !== undefined && record.some((_, column) => unvalued(i, column)));
    return cells.some(mayBeOperation) ? null : "no-transactions";
  }
  if (tables.every((table) => hasNoMoney(table, cells)) && !hasMoneyBeside(cells, tables, unvalued))
    return "investment-without-money";
  return tables.every((table) => isSchedule(table, cells)) ? "loan-schedule" : null;
}
