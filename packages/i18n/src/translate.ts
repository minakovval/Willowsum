import { en } from "./messages/en.ts";
import { uk } from "./messages/uk.ts";
import { FALLBACK_LOCALE, type Locale } from "./languages.ts";
import type { MessageKey, MessageParams, Messages } from "./types.ts";
import { keepNumbersTogether } from "./keepNumbersTogether.ts";
import { pseudoCatalogue } from "./pseudo.ts";
import { BRAND_NAME } from "./brand.generated.ts";

/**
 * One catalogue per registered language (`languages.ts`). The pseudo-locale is generated from English
 * (NFR-09@PoC FR 2). A message writes the product name as `{brand}` (DS-02); it is put in here, after the pseudo
 * catalogue is made, so the name stays Latin in every language and no caller passes it.
 */
function branded(messages: Messages): Messages {
  const entries = Object.entries(messages).map(([key, text]) => [
    key,
    text.replaceAll("{brand}", BRAND_NAME),
  ]);
  return Object.fromEntries(entries) as Messages;
}

export const CATALOGUES: Readonly<Record<Locale, Messages>> = {
  uk: branded(uk),
  en: branded(en),
  "en-XA": branded(pseudoCatalogue(en)),
};

const PLACEHOLDER = /\{(\w+)\}/g;

/** The `{placeholders}` used in a message, sorted. */
export function placeholdersOf(message: string): string[] {
  return [...message.matchAll(PLACEHOLDER)].map((m) => m[1] ?? "").sort();
}

/**
 * Looks up a message: the locale, then English, then the key itself (a missing key never breaks
 * the page, L10N-01 item 9), and substitutes `{placeholders}`. Numbers in the result never break
 * across lines (DS-08 item 11): no-break spaces join digit groups and a number with its unit.
 */
export function translate(locale: Locale, key: MessageKey, params?: MessageParams): string {
  const template = CATALOGUES[locale][key] ?? CATALOGUES[FALLBACK_LOCALE][key] ?? key;
  const text = params
    ? template.replace(PLACEHOLDER, (whole, name: string) =>
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole,
      )
    : template;
  return keepNumbersTogether(text);
}
