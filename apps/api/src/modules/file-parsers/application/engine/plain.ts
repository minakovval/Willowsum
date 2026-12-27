// The boundary of the composed reading: plain data out, and no account number beyond its last 4 characters.
import { Decimal } from "@willowsum/domain-kernel";

import { shownText } from "../../domain/engine/index.ts";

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

/** Free text of the file that may name an account (a sheet name, a column heading): the engine's own mask. */
export const masked = (text: string): string => shownText(text);
