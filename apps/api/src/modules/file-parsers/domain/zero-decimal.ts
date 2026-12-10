import { isCurrencyCode } from "@willowsum/domain-kernel";
import { headerCurrency } from "./currency.ts";

/**
 * Whether the file's amounts are in a currency without fractional units — JPY, KRW, VND — so that «1,234» is thousands
 * and never a fraction (IMP-06@PoC v2 FR 11). The hints speak in a fixed order, and the first one that speaks decides:
 * the caller's hint (a fixed or account currency), the amount column's header, the rows before the table, the script of
 * the text (kana, hangul, Vietnamese letters), the locale. The script and the locale decide only thousands against
 * fractions: they never name the currency. Pure.
 */
export const ZERO_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set(["JPY", "KRW", "VND"]);

export type ZeroDecimalSource = "hint" | "header" | "preamble" | "script" | "locale";

export interface ZeroDecimalInput {
  /** The currency the caller names for the file. */
  readonly hint?: string;
  /** The headers of the table's columns. */
  readonly headers: readonly string[];
  /** The cells of the rows before the table. */
  readonly preamble: readonly string[];
  /** Text cells of the table (a sample). */
  readonly texts: readonly string[];
  /** The file's locale (a BCP 47 tag). */
  readonly locale?: string;
}

const CODE = /(?<![A-Za-z])[A-Z]{3}(?![A-Za-z])/g;
const SCRIPT = /[぀-ヿ가-힯ᄀ-ᇿơưăđẠ-ỹ]/u;
const ZERO_LANGUAGES: ReadonlySet<string> = new Set(["ja", "ko", "vi"]);

/** The source that makes the amounts of the file whole numbers, or null when none of the hints says so. */
export function zeroDecimalSource(input: ZeroDecimalInput): ZeroDecimalSource | null {
  if (input.hint !== undefined && isCurrencyCode(input.hint.toUpperCase()))
    return ZERO_DECIMAL_CURRENCIES.has(input.hint.toUpperCase()) ? "hint" : null;
  const named = input.headers.flatMap((h) => headerCurrency(h) ?? []);
  if (named.length > 0) return named.every((c) => ZERO_DECIMAL_CURRENCIES.has(c)) ? "header" : null;
  const printed = input.preamble
    .flatMap((cell) => (cell.length > 200 ? [] : (cell.match(CODE) ?? [])))
    .filter((code) => isCurrencyCode(code));
  if (printed.length > 0) return printed.every((c) => ZERO_DECIMAL_CURRENCIES.has(c)) ? "preamble" : null;
  if (input.texts.some((t) => SCRIPT.test(t))) return "script";
  const language = input.locale?.toLowerCase().split(/[-_]/)[0];
  return language !== undefined && ZERO_LANGUAGES.has(language) ? "locale" : null;
}
