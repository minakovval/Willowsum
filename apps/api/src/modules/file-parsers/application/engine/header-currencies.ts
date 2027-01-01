// ENG-05@engine FR 2, FR 3: what the names of the sum columns say of the currency while nothing proves the account's.
// An order of the choices only: nothing is proven, filled or selected by it.
import { headerKind, mentionOf } from "../../domain/engine/currency/mention.ts";
import type { EngineReading } from "./types.ts";

const rankOf = (header: string): number => {
  const kind = headerKind(header);
  return kind === "account" ? 0 : kind === null ? 1 : 2;
};

/** The columns the engine takes, or may take, for the sum: the chosen one and the ones its question offers. */
export function sumColumnsOf(
  table: Pick<EngineReading["tables"][number], "firstRecord" | "columns" | "roles">,
  open: EngineReading["open"],
): readonly number[] {
  const asked = open
    .filter((field) => field.field === "amount" && field.table === table.firstRecord)
    .flatMap((field) => field.variants)
    .map((variant) => variant.answers.tables?.[table.firstRecord]?.roles?.amount);
  const all = [table.roles.amount, ...asked].flatMap((amount) => {
    if (amount === null || amount === undefined) return [];
    return typeof amount === "number" ? [amount] : [amount.out, amount.in];
  });
  return [...new Set(all)];
}

/**
 * The currencies a person is offered first where the account's is asked (ENG-05@engine FR 3): what the file shows, then
 * the codes in the names of the sum columns.
 */
export function accountCurrencyHints(
  reading: Pick<EngineReading, "tables" | "open" | "currencyOrder">,
): readonly string[] {
  return [...new Set([...(reading.currencyOrder ?? []), ...headerCurrencyHints(reading)])];
}

const sumHeaders = (reading: Pick<EngineReading, "tables" | "open">): readonly string[] =>
  reading.tables
    .flatMap((table) =>
      sumColumnsOf(table, reading.open).flatMap((at) => {
        const header = table.columns[at]?.header;
        return header ? [header] : [];
      }),
    )
    .sort((a, b) => rankOf(a) - rankOf(b));

/**
 * The codes in the names of the columns the engine takes, or may take, for the sum: the account's column first, then the
 * others in the engine's order, a purchase's or a conversion's last (it is not the account's currency).
 */
export function headerCurrencyHints(reading: Pick<EngineReading, "tables" | "open">): readonly string[] {
  return [...new Set(sumHeaders(reading).flatMap((header) => mentionOf(header, "header").codes))];
}

/** The name of the first of those columns that prints the code; null — none does. */
export function headerCurrencyColumn(
  reading: Pick<EngineReading, "tables" | "open">,
  code: string,
): string | null {
  return sumHeaders(reading).find((header) => mentionOf(header, "header").codes.includes(code)) ?? null;
}

/** Rows per purchase currency over the tables of the file, the most printed first. */
export function purchaseCurrencyCounts(
  reading: Pick<EngineReading, "tables">,
): readonly { readonly currency: string; readonly count: number }[] {
  const counts = new Map<string, number>();
  for (const { code, records } of reading.tables.flatMap((table) => table.purchaseCodes ?? []))
    counts.set(code, (counts.get(code) ?? 0) + records);
  return [...counts]
    .map(([currency, count]) => ({ currency, count }))
    .sort((a, b) => b.count - a.count || a.currency.localeCompare(b.currency));
}
