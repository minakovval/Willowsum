// UX-09, groups 15–17 of #2736: one thing has one word, and Ukrainian texts use plain words instead of jargon.
import { describe, expect, it } from "vitest";
import { uk } from "./messages/uk";

// Word starts: «операція», «мерчант», «контрагент», «холд», «сервер», «невалідний», «некоректний», and the old error prefix «Помилка:».
const BANNED: [string, RegExp][] = [
  ["операція (кажемо «транзакція»)", /операці/i],
  ["мерчант (кажемо «отримувач / платник»)", /мерчант/i],
  ["контрагент (кажемо «отримувач / платник»)", /контрагент/i],
  ["холд", /холд/i],
  ["сервер", /сервер/i],
  ["невалідний", /невалідн/i],
  ["некоректний", /некоректн/i],
  ["«Помилка:» (кажемо «Помилка.»)", /Помилка:/],
];

// Key prefixes left out, each with its reason.
const EXCEPTIONS: [string, string][] = [
  ["gallery", "developer showcase of components, not a product screen"],
];

describe("UX-09: one thing, one word", () => {
  for (const [word, pattern] of BANNED) {
    it(`no Ukrainian text outside the listed exceptions says ${word}`, () => {
      const found = Object.entries(uk)
        .filter(([key]) => !EXCEPTIONS.some(([prefix]) => key.startsWith(prefix)))
        .filter(([, text]) => pattern.test(text))
        .map(([key, text]) => `${key}: ${text}`);
      expect(found).toEqual([]);
    });
  }
});
