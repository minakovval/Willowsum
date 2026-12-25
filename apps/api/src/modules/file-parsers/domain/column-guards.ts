/**
 * IMP-02@PoC FR 9 (#2290, #2303; lead, 2026-12-24): what a column of numbers may not be taken for. Pure; `analysis.ts`
 * passes in its own readings of the headers and the cells.
 */
import { Decimal } from "@willowsum/domain-kernel";
import { headerCurrency, isCurrencyCell } from "./currency.ts";
import { normalizeHeaderCell } from "./format.ts";

interface Column {
  readonly header: string | null;
  readonly cells: readonly string[];
}

type Read = (cell: string) => string | null;

const headerTokens = (header: string | null): readonly string[] =>
  header === null ? [] : normalizeHeaderCell(header).split(" ");
const filledCells = (column: Column): string[] => column.cells.map((c) => c.trim()).filter((c) => c !== "");
const NUMERIC_CODE = /^\d{3}$/;

/** «Валюта», «Код валюти», «Currency», «CCY»: the column says it holds currencies. */
const CURRENCY_NAME =
  /^(?:валют|currenc|curr$|cur$|ccy$|divisa$|devise$|waluta$|moneda$|valuta$|moeda$|wahrung$|waehrung$|whg$|monnaie$)/;
/** Words of a header that names another content than a currency: a cheque's, an account's or an operation's number. */
const OTHER_CONTENT: ReadonlySet<string> = new Set(
  (
    "cheque check chq чек чека number no num nr номер numero account acc рахунок рахунку card картки mcc operation " +
    "операції операціі ref reference id branch terminal atm phone tel телефон філії відділення " +
    "country країна країни страна страны"
  )
    .split(" ")
    .map((w) => normalizeHeaderCell(w)),
);

/**
 * Whether a three-digit number of the column is a currency's numeric code: under a currency's name; under no name, or
 * one that says nothing, only when at least 4/5 of the filled cells are codes, and more than one unless every cell is
 * filled: an empty cell or a code the table does not hold never turns dollars into the account's currency. Under another
 * name it never is: one cheque number «203» is not the koruna. `namesRole` — the header names a role other than a currency.
 */
export function numericCodes(column: Column, namesRole: boolean): boolean {
  const words = headerTokens(column.header);
  if (words.some((w) => CURRENCY_NAME.test(w))) return true;
  if (namesRole || words.some((w) => OTHER_CONTENT.has(w))) return false;
  const values = filledCells(column);
  const codes = values.filter(isCurrencyCell).length;
  return codes * 5 >= values.length * 4 && (codes > 1 || (codes === 1 && column.cells.length === 1));
}

/** Numbers that would pass for currency codes and are none here: not money either, unless the header says so. */
export function refusedCodes(column: Column, namesRole: boolean): boolean {
  const values = filledCells(column);
  return (
    values.some((c) => NUMERIC_CODE.test(c)) &&
    values.every(isCurrencyCell) &&
    !numericCodes(column, namesRole)
  );
}

/** More than 1/5 of the filled cells hold digits that do not read as a number («฿ 450»): the column is no numbers' one. */
export function unreadNumbers(column: Column, isNumber: (cell: string) => boolean): boolean {
  const values = filledCells(column);
  return values.filter((c) => /\p{Nd}/u.test(c) && !isNumber(c)).length * 5 > values.length;
}

const ACCOUNT_CELL =
  /^(?:[A-Z]{2}\d{2}[A-Z0-9 ]{11,}|.*[*•]+ ?\d{4}|(?:card|visa|mastercard|account|acct|iban|картка|картки|карта|рахунок|рах)(?![\p{L}]).*\d{4,})$/iu;
/** «UA21…», «Card 1234», «Картка *1234»: a cell that names an account or a card is no sum that did not read. */
export const accountCell = (cell: string): boolean => ACCOUNT_CELL.test(cell.trim().slice(0, 80));

/** The columns' values and, for each row, how many columns hold each sum (its size, zeros left out). */
interface Sums {
  readonly values: readonly (readonly (Decimal | null)[])[];
  readonly rows: readonly ReadonlyMap<string, number>[];
}

function sumsOf(columns: readonly Column[], read: Read): Sums {
  const rows: Map<string, number>[] = [];
  const values = columns.map((column) =>
    column.cells.map((cell, row) => {
      const text = read(cell);
      const value = text === null ? null : new Decimal(text);
      const counts = (rows[row] ??= new Map<string, number>());
      if (value && !value.isZero()) {
        const size = value.abs().toString();
        counts.set(size, (counts.get(size) ?? 0) + 1);
      }
      return value;
    }),
  );
  return { values, rows };
}

/**
 * Whether the other columns' sums make this one's running balance on at least half of its links. One look-up a link:
 * the work grows with the cells of the table, not with the square of its columns.
 */
function chains(sums: Sums, own: number): boolean {
  const held = sums.values[own]!;
  // Another column of the row holds a sum of this size.
  const moved = (row: number, size: string): boolean =>
    (sums.rows[row]!.get(size) ?? 0) > (held[row]!.abs().toString() === size ? 1 : 0);
  let links = 0;
  let holding = 0;
  for (let i = 1; i < held.length; i++) {
    const [before, after] = [held[i - 1], held[i]];
    if (!before || !after) continue;
    links++;
    const step = after.minus(before).abs().toString();
    // Either end's sum: the rows may run oldest or newest first; a debit and a credit share the links.
    if (moved(i, step) || moved(i - 1, step)) holding++;
  }
  return holding > 0 && holding * 2 >= links;
}

/**
 * Whether a column (by index) is the running total of the other columns' sums. The sums are read once for the table: a
 * file of many signed columns costs its cells, not the square of its columns. One that repeats the sums of the `sides`
 * on most of its rows («10,00;-10,00») is the row's own sum: a running total repeats the first one only.
 */
export function runningTotals(
  columns: readonly Column[],
  sides: ReadonlySet<number>,
  read: Read,
): (own: number) => boolean {
  let table: { sums: Sums; sided: readonly ReadonlySet<string>[] } | null = null;
  const size = (value: Decimal): string => value.abs().toString();
  const readTable = () => {
    const sums = sumsOf(columns, read);
    const sided = sums.rows.map(
      (_, row) =>
        new Set(
          [...sides].flatMap((i) => {
            const value = sums.values[i]![row];
            return value ? [size(value)] : [];
          }),
        ),
    );
    return { sums, sided };
  };
  return (own) => {
    const { sums, sided } = (table ??= readTable());
    const held = sums.values[own]!.flatMap((value, row) => (value ? [sided[row]!.has(size(value))] : []));
    return held.filter(Boolean).length * 2 <= held.length && chains(sums, own);
  };
}

const CARD_OR_ACCOUNT = /(?:^| )(?:debit|credit) (?:card|account|acct|acc)(?: |$)/;
const FEE_OR_BALANCE = /^(?:debit|credit|withdrawal|deposit) (?:fees?|charges|commission|balance)$/;
const LIMIT_NAMES: ReadonlySet<string> = new Set(
  "available limit доступно ліміт".split(" ").map((w) => normalizeHeaderCell(w)),
);

/** «Credit card» with «1234», «Available credit», «Credit balance», «Withdrawal fee»: named by a side's word, yet no sums of that side. */
export const noSideSums = (column: Column): boolean => {
  const words = headerTokens(column.header);
  if (words.some((w) => LIMIT_NAMES.has(w)) || FEE_OR_BALANCE.test(words.join(" "))) return true;
  return CARD_OR_ACCOUNT.test(words.join(" ")) && filledCells(column).every((c) => /^\d{4,}$/.test(c));
};

const NUMBER_NAMES: ReadonlySet<string> = new Set(["no", "number", "num", "nr", "номер", "numero"]);

/** «UTR No», «Cheque Number», «Чек №»: the header says the column holds numbers of something. */
export const numberNamed = (header: string | null): boolean =>
  headerTokens(header).some((w) => NUMBER_NAMES.has(w));

/** #2472: a document a bank numbers, named without «No»: «Cheque», «Chq/Ref», «Voucher». */
const DOCUMENT_NAMES: ReadonlySet<string> = new Set(
  "cheque check chq чек чека voucher instrument".split(" ").map((w) => normalizeHeaderCell(w)),
);

const documentNamed = (header: string | null): boolean =>
  headerTokens(header).some((w) => DOCUMENT_NAMES.has(w));

/** #2472: whole numbers under a numbered document's name («Cheque»): numbers whatever other columns add up to. */
export const documentNumbers = (column: Column): boolean => {
  const values = filledCells(column);
  return documentNamed(column.header) && values.length > 0 && values.every((c) => /^\d+$/.test(c));
};

/**
 * Of a table's number columns, those (by index) of whole numbers of nine digits or more, or of whole numbers under a
 * number's or a numbered document's name («UTR No», «Cheque»): no balance unless the sums of another column add up to
 * it, which a document's own never do: cheque numbers grow by one, as a fee of 1.00 beside them. The caller sees that no
 * header names it a balance or a sum («Cheque Amount»).
 */
export function identifiers(columns: readonly Column[], read: Read): ReadonlySet<number> {
  const suspects = columns.flatMap((column, i) => {
    const values = filledCells(column);
    const whole = values.length > 0 && values.every((c) => /^\d+$/.test(c));
    return whole &&
      (numberNamed(column.header) || documentNamed(column.header) || values.every((c) => c.length >= 9))
      ? [i]
      : [];
  });
  if (suspects.length === 0) return new Set();
  const sums = sumsOf(columns, read);
  return new Set(suspects.filter((i) => documentNamed(columns[i]!.header) || !chains(sums, i)));
}

/** A header that is a currency's code and nothing more («CAD», «CAD$»): the sums of that currency. */
export function codeHeader(header: string | null): string | null {
  if (header === null || !/^\s*[A-Z]{3}\s*\$?\s*$/.test(header)) return null;
  return headerCurrency(header);
}

/** No row fills both columns. */
export function byTurns(a: Column, b: Column): boolean {
  return a.cells.every((cell, row) => cell.trim() === "" || (b.cells[row] ?? "").trim() === "");
}
