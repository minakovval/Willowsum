import { formatMoney, formatNumber, type Locale } from "@willowsum/i18n";

/** A sum as money; a code the formatter does not know is shown beside the number. Display only. */
export const money = (locale: Locale, value: string, currency: string): string =>
  /^[A-Z]{3}$/.test(currency)
    ? formatMoney(locale, value, currency)
    : `${formatNumber(locale, value)} ${currency}`;
