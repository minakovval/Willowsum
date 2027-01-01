import type { Locale, MessageKey, useI18n } from "@willowsum/i18n";
import type { AccountRow } from "../accountsApi.ts";
import { readingOf } from "../accountCurrencyApi.ts";
import { pluralForm } from "../accountsModel.ts";
import { SUPPORTED } from "../AccountCurrency.tsx";

type T = ReturnType<typeof useI18n>["t"];

/** The currencies a phrase has its own words for; any other is named by its code. */
const WORDED = ["UAH", "EUR", "USD", "GBP", "PLN", "CHF"];
const worded = (t: T, form: "in" | "acc", code: string): string =>
  WORDED.includes(code)
    ? t(`importAccounts.cur.${form}.${code}` as MessageKey)
    : t(`importAccounts.cur.${form}.other`, { code });
/** «у гривні», «в євро». */
export const inCurrency = (t: T, code: string): string => worded(t, "in", code);

/** «Гривня (UAH)», «Євро (EUR)». */
export function currencyLabel(t: T, locale: Locale, code: string): string {
  const name =
    code === "UAH"
      ? t("importAccounts.cur.name.UAH")
      : (new Intl.DisplayNames(locale, { type: "currency" }).of(code) ?? code);
  return name === code ? code : `${name.charAt(0).toLocaleUpperCase(locale)}${name.slice(1)} (${code})`;
}

/**
 * IMP-08@main-flows FR 22: the currency of a new account is asked on its card while the file does not prove it (or the
 * person said it themselves).
 */
export function asksCurrency(row: AccountRow): boolean {
  const reading = readingOf(row);
  return (
    !!reading &&
    !reading.multiCurrency &&
    (reading.currencyBasis === "unknown" || reading.currencyBasis === "chosen")
  );
}

/** The only currency the file shows, by a code in an amount header: a sign alone selects nothing (ENG-05@engine FR 3). */
const proposedOf = (row: AccountRow): string | null =>
  row.currencyHintColumn && row.currencyHints?.length === 1 && SUPPORTED.includes(row.currencyHints[0]!)
    ? row.currencyHints[0]!
    : null;

/** The currency selected on the card: the picked one, else the saved one, else the one to propose. */
export const selectedCurrency = (row: AccountRow, picked: string | undefined): string | null =>
  picked ?? row.currency ?? proposedOf(row);

/** One sign stands for many currencies («$»): the rest are behind «Інша…». */
const MOST_BY_SIGN = 4;

export interface CurrencyOption {
  readonly code: string;
  readonly note: string | null;
}

/** The cards: what the file shows and its amount headers name, then the currencies of the purchases, then the person's own choice. */
export function currencyOptions(t: T, locale: Locale, row: AccountRow): readonly CurrencyOption[] {
  const out: CurrencyOption[] = [];
  // Only what an account can be kept in: a file may name XAU or BTC too.
  const add = (code: string, note: string | null) => {
    if (SUPPORTED.includes(code) && !out.some((o) => o.code === code)) out.push({ code, note });
  };
  const bySign = (row.currencyHintsShown ?? []).slice(0, MOST_BY_SIGN);
  for (const code of row.currencyHints ?? [])
    if (!row.currencyHintsShown?.includes(code)) add(code, t("importAccounts.cur.header"));
    else if (bySign.includes(code)) add(code, t("importAccounts.cur.shown"));
  for (const { currency, count } of row.purchaseCurrencies ?? [])
    add(currency, t(`importAccounts.cur.bought.${pluralForm(locale, count)}` as MessageKey, { count }));
  if (row.currency && !out.some((o) => o.code === row.currency)) out.push({ code: row.currency, note: null });
  return out;
}

/** Why the header's currency is selected, with the column's name; null — it is not. */
export function currencyReason(t: T, row: AccountRow, selected: string | null): string | null {
  const hint = proposedOf(row);
  const column = row.currencyHintColumn;
  if (!hint || hint !== selected || !column) return null;
  const others = (row.purchaseCurrencies ?? []).filter((p) => p.currency !== hint);
  return [
    t("importAccounts.cur.proposed", { currency: worded(t, "acc", hint), column }),
    others.length > 0
      ? t("importAccounts.cur.keeps", {
          currencies: others.map((p) => inCurrency(t, p.currency)).join(", "),
        })
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}
