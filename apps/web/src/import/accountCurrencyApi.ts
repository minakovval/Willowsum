import type { AccountRow } from "./accountsApi.ts";

/**
 * IMP-08@main-flows FR 7: the currency of an account of a file — how the server read it. The server part is a separate PR
 * and is not in the contract yet: every field name and code of it is in this file only, so that renaming is one edit.
 */
type CurrencyBasis = "chosen" | "column" | "header" | "equal-amounts" | "account" | "unknown";

export interface CurrencyReading {
  readonly currency: string | null;
  readonly multiCurrency: boolean;
  readonly currencyBasis: CurrencyBasis;
  readonly currencyBasisColumn: string | null;
}

/** The refusal of a row whose existing account has another currency. */
export const CURRENCY_OF_ACCOUNT = "ACCOUNT_CURRENCY_MISMATCH";

/** The reading of a row; null — the server does not send it, so nothing is said about it. */
export function readingOf(row: AccountRow): CurrencyReading | null {
  const r = row as AccountRow & Partial<CurrencyReading>;
  return r.currencyBasis === undefined
    ? null
    : {
        currency: r.currency,
        multiCurrency: r.multiCurrency === true,
        currencyBasis: r.currencyBasis,
        currencyBasisColumn: r.currencyBasisColumn ?? null,
      };
}
