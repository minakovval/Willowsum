import { DATE_ORDERS, dateCell, numberCell, readDate, readNumber } from "./values.ts";

/** A decimal text without its sign and padding zeros: «-0012.50» → «12.5». Text only, never a number. */
const bare = (value: string): string =>
  value
    .replace(/^-/, "")
    .replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "")
    .replace(/^0+(?=\d)/, "");

/**
 * Do a row's cells show an event's date and amount (ENG-07@engine AC7: the row of a parse that kept no read options is
 * checked against the event sealed for it)? Any order of the date and either decimal mark; the sign is left out, since
 * a column or a word may give it. False where either is unknown.
 */
export function rowShowsEvent(cells: readonly string[], date: string | null, amount: string | null): boolean {
  if (date === null || amount === null) return false;
  const dated = cells.some((cell) => {
    const read = dateCell(cell, { compact: true });
    return read !== null && DATE_ORDERS.some((order) => readDate(read, order) === date);
  });
  return (
    dated &&
    cells.some((cell) => {
      const read = numberCell(cell);
      return (
        read !== null &&
        ([".", ","] as const).some((mark) => {
          const value = readNumber(read, mark)?.value;
          return value !== undefined && bare(value) === bare(amount);
        })
      );
    })
  );
}
