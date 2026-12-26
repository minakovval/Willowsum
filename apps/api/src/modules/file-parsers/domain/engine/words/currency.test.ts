// The column names that say «currency» (ENG-06 FR 2) and the short forms of currencies in a cell (ENG-05 FR 3).
import { describe, expect, it } from "vitest";

import { isCurrencyText, mentionOf } from "../currency/mention.ts";
import { namesCurrency } from "./currency.ts";
import { DICTIONARIES } from "./roles.ts";

const dictionaryWords = Object.values(DICTIONARIES).flatMap((d) => [
  ...((d.headers as { currency?: readonly string[] }).currency ?? []),
]);

describe("a column name that says «currency»", () => {
  it.each([...new Set(dictionaryWords)])("ENG-06@engine FR 2: the dictionary word «%s»", (word) => {
    expect(namesCurrency(word)).toBe(true);
  });

  it.each([
    "Moneda",
    "Mena",
    "Penznem",
    "Kod waluty",
    "Kód měny",
    "Kód meny",
    "Codul valutei",
    "Codul monedei",
    "Κωδικός νομίσματος",
    "Valuutan koodi",
    "Code devises",
    "Kontovaluta",
    "Tilivaluutta",
    "Kontowaehrung",
    "Kontowährung",
    "Währungscode",
    "Valutakod",
    "Valutakode",
    "Valutacode",
    "Valuuttakoodi",
    "Ccy",
    "Curr.",
    "Cur",
    "Whg",
    "Wal.",
    "Вал.",
    "W\u00e4h\u200brung",
    "Wa\u0308hrung",
    "\uff23\uff23\uff39",
  ])("ENG-06@engine FR 2: «%s»", (header) => {
    expect(namesCurrency(header)).toBe(true);
  });

  it.each([
    "menna",
    "Valutakurs",
    "Valutadatum",
    "Description",
    "Referenz",
    "Curry",
    "Walmart",
    "Postcode",
    "Kod",
    "Code",
    "",
    "a".repeat(5_000),
  ])("ENG-06@engine FR 2: «%s» is no currency column name", (header) => {
    expect(namesCurrency(header)).toBe(false);
  });
});

describe("a short form of a currency", () => {
  const francs = ["CHF", "XOF", "XAF", "XPF"];
  it.each([
    ["Fr", francs],
    [" Fr. ", francs],
    ["sFr", francs],
    ["SFr.", francs],
    ["Ft", ["HUF"]],
    ["лв", ["BGN"]],
    ["лв.", ["BGN"]],
    ["zl", ["PLN"]],
    ["Kc", ["CZK"]],
  ])("ENG-05@engine FR 3: «%s» as a whole cell only narrows", (text, candidates) => {
    expect(mentionOf(text, "cell")).toEqual({ codes: [], shared: [candidates] });
    expect(isCurrencyText(text)).toBe(true);
  });

  it.each(["Fr. Müller", "20 ft", "Fr 13.02", "Fr..", "ft", "FR", "Fr,", `Fr${" ".repeat(100)}x`])(
    "ENG-05@engine FR 3: «%s» is no short form",
    (text) => {
      expect(mentionOf(text, "cell").shared.flat()).not.toContain("CHF");
      expect(mentionOf(text, "cell").shared.flat()).not.toContain("HUF");
      expect(isCurrencyText(text)).toBe(false);
    },
  );

  it.each(["header", "line"] as const)("ENG-05@engine FR 3: no short form in a %s", (place) => {
    for (const text of ["Fr.", "Ft", "zl"]) expect(mentionOf(text, place).shared).toEqual([]);
  });
});
