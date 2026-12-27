// The texts of a record the import shows or checks (ENG-08 FR 16): no card number or IBAN whole, and a digest of each
// cell so that a text of another reading can be told to stand in the same record without the cells leaving the worker.
import { createHash } from "node:crypto";

import { EVENT_LIMITS } from "../../domain/events.ts";

/** One form for both sides of a comparison. */
const normalised = (text: string): string =>
  text
    .slice(0, EVENT_LIMITS.textChars * 2)
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, EVENT_LIMITS.textChars)
    .trim();

export const textDigest = (text: string): string =>
  createHash("sha256").update(normalised(text)).digest("base64");

const IBAN = /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}(?![\p{L}\p{N}])/giu;
/** Digits parted by anything but letters: a card or account number however it is printed. */
const LONG_NUMBER = /\d(?:[^\p{L}\d]{0,3}\d){7,}/gu;
const tail = (text: string): string => `…${text.slice(-4)}`;

/** The words of the cells given as one description, or null when they hold none. */
export function shownWords(cells: readonly string[]): string | null {
  const joined = cells
    .map((cell) =>
      normalised(cell)
        .replace(IBAN, (found) => tail(found.replace(/ /g, "")))
        .replace(LONG_NUMBER, (found) => tail(found.replace(/\D/g, ""))),
    )
    .filter((cell) => cell !== "")
    .join(EVENT_LIMITS.descriptionJoin);
  return joined === "" ? null : joined.slice(0, EVENT_LIMITS.textChars);
}
