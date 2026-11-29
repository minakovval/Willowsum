import { describe, expect, it } from "vitest";
import { keyOfBankCategory, keyOfKeyword, keyOfMcc } from "./dictionary.ts";

/**
 * BUD-01@PoC FR 4, AC9–AC11: the built-in dictionary of keywords and MCC, and the bank's category labels, as pure tables
 * from a code or a text to the stable key of a system category. What is not listed gives none: no guess.
 */
describe("BUD-01@PoC AC11: the dictionary of MCC", () => {
  it("BUD-01@PoC AC11: MCC 5411 is «groceries»; a range, a leading zero and an unknown code are read as the table says", () => {
    expect(keyOfMcc("5411")).toBe("groceries");
    expect(keyOfMcc("5814")).toBe("cafes");
    expect(keyOfMcc("0742")).toBe("pets");
    expect(keyOfMcc("5541")).toBe("fuel");
    expect(keyOfMcc("9999")).toBeNull();
    expect(keyOfMcc("541")).toBeNull();
    expect(keyOfMcc("abcd")).toBeNull();
    expect(keyOfMcc(null)).toBeNull();
  });

  it("BUD-01@PoC AC11: the keywords of a merchant's name count as words, not as parts of a word", () => {
    expect(keyOfKeyword("SILPO 1234 KYIV")).toBe("groceries");
    expect(keyOfKeyword("Сільпо")).toBe("groceries");
    expect(keyOfKeyword("Silpotech Ltd")).toBeNull();
    expect(keyOfKeyword(null)).toBeNull();
  });
});

describe("BUD-01@PoC AC9: the bank's own category", () => {
  it("BUD-01@PoC AC9: «Супермаркети» is «groceries» whatever the case, the diacritics and the spaces; an unknown label gives none", () => {
    expect(keyOfBankCategory("Супермаркети")).toBe("groceries");
    expect(keyOfBankCategory("  СУПЕРМАРКЕТИ ")).toBe("groceries");
    expect(keyOfBankCategory("Кафе  і ресторани")).toBe("cafes");
    expect(keyOfBankCategory("Невідома категорія банку")).toBeNull();
    expect(keyOfBankCategory(null)).toBeNull();
  });
});
