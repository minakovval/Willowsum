// The boundary of the composed reading: plain data out, and no account number beyond its last 4 characters.
import { Decimal } from "@willowsum/domain-kernel";

/** Decimals to strings, maps and sets to records and arrays, no absent key, nothing frozen or of a class. */
export function plain<T>(value: unknown): T {
  const made = (own: unknown): unknown => {
    if (own instanceof Decimal) return own.toFixed();
    if (own instanceof Map) return made(Object.fromEntries(own));
    if (own instanceof Set || Array.isArray(own)) return [...own].map(made);
    if (own === null || typeof own !== "object") return own;
    return Object.fromEntries(
      Object.entries(own).flatMap(([key, inner]) => (inner === undefined ? [] : [[key, made(inner)]])),
    );
  };
  return made(value) as T;
}

/** An IBAN or a long run of digits, as people write them in a name or a heading. */
const NUMBER_LIKE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){10,30}\b|\d(?:[ -]?\d){7,}/g;

/** Free text of the file that may name an account: a sheet name, a column heading. */
export const masked = (text: string): string =>
  text.replace(NUMBER_LIKE, (found) => `…${found.replace(/[ -]/g, "").slice(-4)}`);
