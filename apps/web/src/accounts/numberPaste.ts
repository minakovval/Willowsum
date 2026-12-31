import { ibanValid, luhnValid, normalNumber } from "./newAccount.ts";

/**
 * CMP-02@ds FR 18: what «Номер» takes from pasted payment details — only the IBAN, or only the last 4 digits of a full
 * card number. The full card number is never kept: not in the field, not in the state, not in a message or a log. The
 * text is read here, in the browser, and goes nowhere else.
 */
export type PastedNumber =
  | { kind: "iban"; number: string }
  | { kind: "card"; last4: string }
  /** Two candidates, or a broken IBAN among other words. `hasCard`: the text must not be kept anywhere. */
  | { kind: "unclear"; hasCard: boolean };

/** The length of an IBAN by country (the SWIFT registry), for those a Ukrainian or European statement names. */
const IBAN_LENGTHS: Readonly<Record<string, number>> = Object.fromEntries(
  (
    "AD24 AE23 AT20 AZ28 BA20 BE16 BG22 CH21 CY28 CZ24 DE22 DK18 EE20 ES24 FI18 FO18 FR27 GB22 GE22 " +
    "GI23 GL18 GR27 HR21 HU28 IE22 IL23 IS26 IT27 KZ20 LI21 LT20 LU20 LV21 MC27 MD24 ME22 MK19 MT31 NL18 NO15 PL28 PT25 RO24 RS22 SE24 " +
    "SI19 SK24 SM27 TR26 UA29 VA22 XK20"
  )
    .split(" ")
    .map((c) => [c.slice(0, 2), Number(c.slice(2))]),
);

const SEPARATOR = /^[ .\-\u00a0\u2010-\u2015\u2212\u202f]$/u;

/** «VI4000…»: a card number after two letters passes the check of an IBAN by chance, once in 97. */
const isCardAfterLetters = (chars: string): boolean =>
  /^\d{13,19}$/.test(chars.slice(2)) && luhnValid(chars.slice(2));

/**
 * «CARD4111 1111 1111 1111 12/27»: the first groups after the letters are a card and more text follows. An IBAN in groups
 * has two digits there («UA21 3223 …»), a solid one has no group that ends inside it.
 */
function cardStartsAt(text: string, from: number): boolean {
  const [run = ""] =
    /^\d(?:[ .\-\u00a0\u2010-\u2015\u2212\u202f]?\d)*/u.exec(text.slice(from, from + 40)) ?? [];
  if (!/^\d{4}/.test(run)) return false;
  let digits = "";
  for (const group of run.match(/\d+/g) ?? []) {
    digits += group;
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) return true;
  }
  return false;
}

/** The IBAN that starts at `from`: where it ends and whether its check digits hold; null if it is no IBAN. */
function ibanAt(text: string, from: number): { end: number; number: string; valid: boolean } | null {
  const known = IBAN_LENGTHS[text.slice(from, from + 2)];
  let chars = "";
  let longest: { end: number; number: string; valid: boolean } | null = null;
  const card = cardStartsAt(text, from + 2);
  for (let i = from; i < text.length && chars.length < (known ?? 34); i++) {
    const c = text.charAt(i);
    if (/[A-Z0-9]/.test(c)) {
      chars += c;
      const boundary = !/[A-Z0-9]/.test(text.charAt(i + 1));
      if (
        known === undefined &&
        boundary &&
        chars.length >= 15 &&
        ibanValid(chars) &&
        !card &&
        !isCardAfterLetters(chars)
      )
        longest = { end: i + 1, number: chars, valid: true };
      if (chars.length === known) {
        // «Card No4111 1111 1111 1111» is no Norwegian IBAN: an IBAN ends where the word does, and a wrong one also
        // starts where a word does («CREDIT4111…»).
        if (!boundary || (card && !/^\d+$/.test(text.slice(from + 2, i + 1)))) return null;
        const valid = ibanValid(chars);
        return valid || !/[A-Z0-9]/.test(text.charAt(from - 1)) ? { end: i + 1, number: chars, valid } : null;
      }
    } else if (!SEPARATOR.test(c) || SEPARATOR.test(text.charAt(i - 1))) break;
  }
  return longest;
}

/** The IBANs of the text and the text without them: their digits are never read as a card. */
function withoutIbans(text: string) {
  const valid = new Set<string>();
  let broken = 0;
  let rest = "";
  let at = 0;
  for (const m of text.matchAll(/[A-Z]{2}\d{2}/g)) {
    if (m.index < at) continue;
    const found = ibanAt(text, m.index);
    if (!found) continue;
    if (found.valid) valid.add(found.number);
    else broken++;
    rest += `${text.slice(at, m.index)}#`;
    at = found.end;
  }
  return { valid, broken, rest: rest + text.slice(at) };
}

/** The cards of a text without its valid IBANs. A wrong IBAN beside other words may have a card's digits in it. */
function cardsBeside({ valid, broken, rest }: ReturnType<typeof withoutIbans>, text: string): string[] {
  if (broken === 0 || !/[^#\s]/.test(rest)) return cardsOf(rest);
  let left = text;
  for (const iban of valid) left = left.replace(new RegExp([...iban].join("[^A-Z0-9]?"), "g"), "#");
  return cardsOf(left);
}

/** 16 first: the usual card, so that a date or a code typed after it is not read as part of the number. */
const CARD_LENGTHS = [16, 15, 19, 18, 17, 14, 13];
/** How a card is printed in groups: 4-4-4-4(-3), 4-6-5, 4-6-4. */
const PRINTED = /^(?:4,4,4,4(?:,3)?|4,6,[45])$/;
/** A Polish account number without «PL»: «61 1090 1014 …». Groups of it may pass the card check by chance. */
const POLISH_ACCOUNT = "2,4,4,4,4,4,4";
/** At the start of the digits, or with right check digits: «01.12.2026 4111 …» has the same groups and is a card. */
const isPolishAccount = (groups: readonly string[], from: number): boolean => {
  const own = groups.slice(from, from + 7);
  return own.map((g) => g.length).join() === POLISH_ACCOUNT && (from === 0 || ibanValid(`PL${own.join("")}`));
};
const BETWEEN = "[ .\\-\\u00a0\\u2010-\\u2015\\u2212\\u202f]";
const RUN = new RegExp(`\\d(?:${BETWEEN}?\\d)*`, "gu");
/** «4111 - 1111 - 1111 - 1111»: digits with wider gaps, where only a printed card is taken. */
const WIDE_RUN = new RegExp(`\\d(?:${BETWEEN}{0,3}\\d)*`, "gu");

function cardsOf(rest: string): string[] {
  const found = new Set<string>();
  for (const [run] of rest.matchAll(RUN)) {
    const groups = run.match(/\d+/g) ?? [];
    const lengths = groups.map((g) => g.length);
    // A run no longer than a card is refused as one whatever its groups (FIN-01 FR 3); of a longer one only a printed
    // card is taken: «11773016-11111018-00000000» is an account number, not a card and something else.
    const short = run.replace(/\D/g, "").length <= 19;
    for (let i = 0; i < groups.length; i++) {
      if (isPolishAccount(groups, i)) {
        i += 6;
        continue;
      }
      // The digits of the groups from `i` on, by length: a number ends where a group does.
      const ends = new Map<number, number>();
      let digits = "";
      for (let j = i; j < groups.length && digits.length < 19; j++) {
        digits += groups[j];
        if (short || j === i || PRINTED.test(lengths.slice(i, j + 1).join())) ends.set(digits.length, j);
      }
      const length = CARD_LENGTHS.find((n) => ends.has(n) && luhnValid(digits.slice(0, n)));
      if (length === undefined) continue;
      found.add(digits.slice(0, length));
      i = ends.get(length) ?? i;
    }
  }
  for (const m of rest.matchAll(WIDE_RUN)) {
    const groups = m[0].match(/\d+/g) ?? [];
    const lengths = groups.map((g) => g.length);
    // «UA21 - 3223 - 1300 - …»: the digits of a valid IBAN are not a card, what follows them may be one.
    // «Card No12 - 4111 - …» has no IBAN: its check digits do not hold.
    const country = /(?<![A-Z0-9])[A-Z]{2}$/.exec(rest.slice(Math.max(0, m.index - 3), m.index))?.[0] ?? "";
    const ibanDigits = (IBAN_LENGTHS[country] ?? 2) - 2;
    const own =
      ibanDigits > 0 && lengths[0] === 2 && ibanValid(country + groups.join("").slice(0, ibanDigits));
    let iban = own ? ibanDigits : 0;
    for (let i = 0; i < groups.length; i++) {
      if (iban > 0) {
        iban -= lengths[i] ?? 0;
        continue;
      }
      if (isPolishAccount(groups, i)) {
        i += 6;
        continue;
      }
      const size = [4, 5, 3].find(
        (n) => PRINTED.test(lengths.slice(i, i + n).join()) && luhnValid(groups.slice(i, i + n).join("")),
      );
      if (size === undefined) continue;
      found.add(groups.slice(i, i + size).join(""));
      i += size - 1;
    }
  }
  return [...found];
}

/** Marks no one sees (zero-width, soft hyphen) come along with a copied text and would split a number. */
const UNSEEN = /\u00ad|\u200b|\u200c|\u200d|\u2060|\ufeff/gu;

const upper = (text: string): string => text.replace(UNSEEN, "").replace(/\s+/g, " ").trim().toUpperCase();

/** The full card numbers written in a text, spaces and dashes taken out. */
export const cardNumbersIn = (text: string): string[] => {
  const read = upper(text);
  return cardsBeside(withoutIbans(read), read);
};

/** Null: the text needs no help — a lone IBAN, a tail of 4, an account number or words without a number. */
export function findAccountNumberInPaste(pasted: string): PastedNumber | null {
  const text = upper(pasted);
  const found = withoutIbans(text);
  const { valid, broken, rest } = found;
  const cards = cardsBeside(found, text);
  const [iban] = valid;
  if (valid.size === 1 && iban !== undefined)
    return normalNumber(text) === iban ? null : { kind: "iban", number: iban };
  const [card] = cards;
  if (valid.size === 0 && broken === 0 && cards.length === 1 && card !== undefined)
    return { kind: "card", last4: card.slice(-4) };
  const loneBroken = broken === 1 && cards.length === 0 && !/[^#\s]/.test(rest);
  if (valid.size > 1 || cards.length > 0 || (broken > 0 && !loneBroken))
    return { kind: "unclear", hasCard: cards.length > 0 };
  return null;
}
