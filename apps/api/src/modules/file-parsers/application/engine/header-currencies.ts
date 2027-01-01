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

/**
 * The codes in the names of the columns the engine takes, or may take, for the sum: the account's column first, then the
 * others in the engine's order, a purchase's or a conversion's last (it is not the account's currency).
 */
export function headerCurrencyHints(reading: Pick<EngineReading, "tables" | "open">): readonly string[] {
  const headers = reading.tables.flatMap((table) =>
    sumColumnsOf(table, reading.open).flatMap((at) => {
      const header = table.columns[at]?.header;
      return header ? [header] : [];
    }),
  );
  const ordered = headers.sort((a, b) => rankOf(a) - rankOf(b));
  return [...new Set(ordered.flatMap((header) => mentionOf(header, "header").codes))];
}
