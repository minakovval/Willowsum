// A statement that holds no money is refused with its reason (ENG-06 FR 10, edge case 5). A refusal is final, so it
// needs strong signs: in doubt there is none and the amount stays open.
import { dateReadings, decideDates } from "../dates/column.ts";
import { rowShape } from "../table/values.ts";
import { currencyMarked, HEADER_WORDS, named, type Table } from "./roles.ts";
import type { SearchInput } from "./search.ts";

export type RefusalReason = "investment-statement" | "loan-schedule";

/** ISO 6166: the letters as numbers, then the Luhn check. */
function isIsin(text: string): boolean {
  if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(text)) return false;
  const digits = [...text].map((char) => parseInt(char, 36)).join("");
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = Number(digits[digits.length - 1 - i]) * (i % 2 === 0 ? 1 : 2);
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
}

function isInvestment({ cells }: SearchInput, table: Table): boolean {
  const figures = [...table.figures.values()];
  if (figures.length === 0 || table.unreadColumns.length > 0) return false;
  const header = (column: number) => table.headers[column]!;
  const column = (at: number) => table.data.map((record) => (cells[record]![at] ?? "").trim());
  const securities =
    figures.some((f) => f.excluded !== "row-number" && named(header(f.column), HEADER_WORDS.securities)) ||
    table.texts.some((at) => {
      const filled = column(at).filter(Boolean);
      return filled.length > 0 && filled.filter(isIsin).length * 2 > filled.length;
    });
  const noMoney = figures.every((f) => {
    const own = header(f.column);
    if (named(own, HEADER_WORDS.money)) return false;
    const { holding, price, counter } = HEADER_WORDS;
    return f.excluded === "row-number" || named(own, [...holding, ...price, ...counter]);
  });
  // A price in a row that counts no papers, or a figure among the texts, may be money that moved.
  const by = (list: readonly string[]) => figures.filter((f) => named(header(f.column), list));
  const [prices, holdings] = [by(HEADER_WORDS.price), by(HEADER_WORDS.holding)];
  const filled = (list: typeof figures, row: number) => list.some((f) => f.values[row] || f.unread[row]);
  const loose =
    table.data.some((_, row) => filled(prices, row) && !filled(holdings, row)) ||
    table.texts.some((at) => column(at).some((cell) => rowShape(cell) === "figure"));
  return (
    securities &&
    noMoney &&
    !loose &&
    table.headers.every(
      (own, at) => named(own, HEADER_WORDS.price) || !column(at).some((cell) => currencyMarked(cell)),
    )
  );
}

function isLoanSchedule(input: SearchInput, table: Table): boolean {
  const columns = (list: readonly string[]) =>
    table.headers.flatMap((header, column) => (named(header, list) ? [column] : []));
  const principal = columns(HEADER_WORDS.principal);
  const interest = columns(HEADER_WORDS.interest);
  if (!principal.some((column) => interest.some((other) => other !== column))) return false;
  if (table.dates.length === 0) return false;
  const { cells, uploadedOn, period } = input;
  const decided = decideDates({
    columns: table.dates.map((column) => ({
      cells: table.data.map((record) => cells[record]![column] ?? ""),
    })),
    uploadedOn,
    ...(period ? { period } : {}),
  });
  // By filled cell: whether it is to come in every order of its date.
  const coming = decided.columns.flatMap((column) => {
    const orders = dateReadings(column);
    return table.data.flatMap((_, row) => {
      const dates = orders.flatMap((order) => order[row] ?? []);
      return dates.length > 0 ? [dates.length === orders.length && dates.every((d) => d > uploadedOn)] : [];
    });
  });
  if (!coming.includes(true)) return false;
  // With a past date it may be a statement of payments made that also names the next one: a text, a second date or a
  // minus says so. A schedule under way has none of them.
  const plain =
    table.texts.length === 0 &&
    table.dates.length === 1 &&
    ![...table.figures.values()].some((f) => f.values.some((value) => value?.isNegative()));
  return plain || !coming.includes(false);
}

export function refusalOf(input: SearchInput, table: Table): RefusalReason | null {
  if (isInvestment(input, table)) return "investment-statement";
  return isLoanSchedule(input, table) ? "loan-schedule" : null;
}
