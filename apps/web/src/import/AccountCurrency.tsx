import { useI18n } from "@willowsum/i18n";
import { StepMarker } from "@willowsum/ui";
import type { AccountItem } from "./api.ts";
import type { CurrencyReading } from "./accountCurrencyApi.ts";
import "./import.css";

/** What the row says about the currency of its account: the reading, the codes of it and whose it is. */
export interface CurrencyFact {
  readonly reading: CurrencyReading;
  readonly codes: readonly string[];
  /** The currency of the account the person chose as theirs: nothing to choose (FR 7). */
  readonly ofAccount: boolean;
}

/**
 * The fact of «Це мій наявний»: the account's own currencies win over the file's reading; with «+ додати ще валюту»
 * (`added`) the account is read as one in several currencies.
 */
export function accountFact(account: AccountItem, added: readonly string[] = []): CurrencyFact | null {
  const own = account.currencies.map((c) => c.currency);
  if (own.length === 0) return null;
  const codes = [...new Set([...own, ...added])];
  return {
    reading: {
      currency: codes.length === 1 ? codes[0]! : null,
      multiCurrency: codes.length > 1,
      currencyBasis: "account",
      currencyBasisColumn: null,
    },
    codes,
    ofAccount: true,
  };
}

type T = ReturnType<typeof useI18n>["t"];

/** «UAH · одна валюта» / «UAH, EUR · кілька валют» / «Валюту рахунку не визначено». */
function factText(t: T, reading: CurrencyReading, codes: readonly string[]): string {
  if (reading.multiCurrency) return t("importAccounts.cur.several", { currencies: codes.join(", ") });
  return reading.currency
    ? t("importAccounts.cur.one", { currency: reading.currency })
    : t("importAccounts.cur.unknown");
}

/** The ground of the reading in one line; an inference is worded as one, never as certain. */
function groundText(t: T, reading: CurrencyReading, ofAccount = false): string {
  const column = reading.currencyBasisColumn;
  switch (reading.currencyBasis) {
    case "chosen":
      return t("importAccounts.cur.basis.chosen");
    case "column":
      return column
        ? t("importAccounts.cur.basis.column", { column })
        : t("importAccounts.cur.basis.columnUnnamed");
    case "header":
      return column
        ? t("importAccounts.cur.basis.header", { column })
        : t("importAccounts.cur.basis.headerUnnamed");
    case "equal-amounts":
      return t("importAccounts.cur.basis.equal");
    case "account":
      return t(ofAccount ? "importAccounts.cur.basis.ofAccount" : "importAccounts.cur.basis.account");
    default:
      return t("importAccounts.cur.basis.unknown");
  }
}

export function CurrencyLine({ fact }: { fact: CurrencyFact }) {
  const { t } = useI18n();
  const known = fact.reading.multiCurrency || fact.reading.currency !== null;
  return (
    <span className="imp-acc-currency">
      <span className="imp-acc-currency-fact">
        {known ? null : <StepMarker state="error" />}
        <span>{factText(t, fact.reading, fact.codes)}</span>
      </span>
      <span className="imp-note imp-acc-ground">{groundText(t, fact.reading, fact.ofAccount)}</span>
    </span>
  );
}
