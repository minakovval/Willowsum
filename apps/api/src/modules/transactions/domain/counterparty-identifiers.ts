/**
 * The counterparty's IBAN and code of an imported transaction (IMP-01@import FR 24–26): what each is, what of it may be
 * shown, and whether two are the same by their keyed hashes. Pure. An IBAN and a code of a person are personal data: stored
 * sealed with the space's key, shown only by `shownIdentifier`; the ЄДРПОУ of a legal entity is public. No value goes
 * into an error or a log.
 */

/** What an import gives for a row; `edrpou`: the column's header says ЄДРПОУ, or the file is of a Ukrainian bank. */
export interface CounterpartyIdentifiersInput {
  readonly iban?: string | null;
  readonly code?: { readonly value: string; readonly edrpou: boolean } | null;
}

export interface CounterpartyCode {
  readonly value: string;
  /** ЄДРПОУ of a legal entity: kept and shown in full. False: personal data, as an IBAN. */
  readonly public: boolean;
}

/** The longest code kept, normalised (a tax number of any country is shorter). */
export const COUNTERPARTY_CODE_MAX = 40;
/** FR 24: a personal code shorter than this shows none of its characters. */
const TAIL_FROM = 8;

const compact = (text: string): string =>
  text
    .normalize("NFKC")
    .replace(/[\s\p{Cf}.-]/gu, "")
    .toUpperCase();

/** An IBAN as compared and kept: no separators, upper case; null — not one (its shape or its ISO 7064 check digits). */
export function normalIban(text: string | null | undefined): string | null {
  if (text == null || text.length > 100) return null;
  const iban = compact(text);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return null;
  let rest = 0;
  for (const c of iban.slice(4) + iban.slice(0, 4))
    for (const digit of String(parseInt(c, 36))) rest = (rest * 10 + Number(digit)) % 97;
  return rest === 1 ? iban : null;
}

/** Exactly 8 digits with the check digit of the ЄДРПОУ register. */
export function isEdrpou(code: string): boolean {
  if (!/^\d{8}$/.test(code) || code === "00000000") return false;
  const n = Number(code);
  const weights = n < 30_000_000 || n > 60_000_000 ? [1, 2, 3, 4, 5, 6, 7] : [7, 1, 2, 3, 4, 5, 6];
  const rest = (add: number) => weights.reduce((sum, w, i) => sum + (w + add) * Number(code[i]), 0) % 11;
  const first = rest(0);
  return (first === 10 ? rest(2) % 10 : first) === Number(code[7]);
}

/** The code as kept; null — nothing that can be one (empty, no digit, too long, other characters). */
export function counterpartyCode(input: CounterpartyIdentifiersInput["code"]): CounterpartyCode | null {
  if (!input || input.value.length > 200) return null;
  const value = compact(input.value);
  if (value.length > COUNTERPARTY_CODE_MAX || !/^[\p{L}\p{N}/]+$/u.test(value) || !/\p{N}/u.test(value))
    return null;
  return { value, public: input.edrpou && isEdrpou(value) };
}

/** The characters of a personal identifier that may be shown; null — none of them. */
export const identifierTail = (value: string): string | null =>
  value.length < TAIL_FROM ? null : value.slice(-4);

/** A personal identifier on a screen, in the API, an export, the audit log: «…1234», or «•••» for a short one. */
export const shownIdentifier = (tail: string | null): string => (tail === null ? "•••" : `…${tail}`);

/**
 * A counterparty cell that is an identifier and nothing else, so no name: an IBAN, or a code by its shape — 8 digits
 * (ЄДРПОУ, a DNI without its letter), 10 (a Ukrainian tax number), 11 (PESEL), a DNI or a NIE. Null — a name.
 */
export function identifierCell(
  text: string | null,
): { readonly iban: string } | { readonly code: string } | null {
  if (text === null) return null;
  const iban = normalIban(text);
  if (iban !== null) return { iban };
  const cell = text.normalize("NFKC").trim().toUpperCase();
  return /^(?:\d{8}|\d{10}|\d{11}|\d{8}[ -]?[A-Z]|[XYZ][ -]?\d{7}[ -]?[A-Z])$/.test(cell)
    ? { code: compact(cell) }
    : null;
}

/**
 * FR 24: whether two hashes of one space (`identifierHash`) are of the same identifier, compared in constant time; row
 * matching by a full IBAN (IMP-03@import) uses it.
 */
export function sameIdentifier(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === null || b === null || a.length !== b.length) return false;
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a[i]! ^ b[i]!;
  return different === 0;
}
