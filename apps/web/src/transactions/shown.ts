import type { RowMoney } from "@willowsum/ui";
import type { TransactionItem } from "./list.ts";

/**
 * FIN-03@PoC FR 13 (E-2, part 2): what a row of the list shows as the record's name and amount — one rule for the
 * table, the account card and the examples of the bulk actions. The extra fields come from the server's list; a
 * reply without them (an older server) falls back to the plain fields.
 */
type Named = Pick<TransactionItem, "counterparty" | "bankDescription"> &
  Partial<Pick<TransactionItem, "merchantName" | "pairAccount">>;

const filled = (text: string | null | undefined): text is string => !!text && text.trim() !== "";

/**
 * The name: for an own transfer the other account's name; else the first non-empty of the merchant (cleaned name),
 * the counterparty, the bank's description as it is; `none` when all are empty.
 */
export function shownName(item: Named, none: string): string {
  for (const text of [item.pairAccount?.name, item.merchantName, item.counterparty, item.bankDescription])
    if (filled(text)) return text;
  return none;
}

export interface ShownAmount {
  readonly amount: RowMoney;
  /** The record's own-currency amount under the main one, only when the main one is the converted amount. */
  readonly secondary?: RowMoney;
  /** No rate on the date: the main amount is the record's own, «немає курсу» stands under it. */
  readonly noRate?: boolean;
}

/**
 * The main amount is in the space's currency at the rate of the day; under it, smaller, the record's own amount.
 * A record already in the space's currency is one line; with no rate the own amount stays with «немає курсу».
 */
export function shownAmount(
  item: Pick<TransactionItem, "amount"> & Partial<Pick<TransactionItem, "baseAmount">>,
): ShownAmount {
  const own = { value: item.amount.amount, currency: item.amount.currency };
  const base = item.baseAmount;
  if (!base) return { amount: own };
  if (base.amount === null)
    return base.unavailable === "no-rate" ? { amount: own, noRate: true } : { amount: own };
  const main = { value: base.amount.amount, currency: base.amount.currency };
  if (!base.converted || (main.currency === own.currency && main.value === own.value)) return { amount: own };
  return { amount: main, secondary: own };
}
