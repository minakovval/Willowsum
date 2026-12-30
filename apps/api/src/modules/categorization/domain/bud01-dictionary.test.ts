import { describe, expect, it } from "vitest";
import { keyOfBankCategory, keyOfImportKeyword, keyOfKeyword, keyOfMcc } from "./dictionary.ts";

/**
 * BUD-01@poc FR 4, AC9–AC11: the built-in dictionary of keywords and MCC, and the bank's category labels, as pure tables
 * from a code or a text to the stable key of a system category. What is not listed gives none: no guess.
 */
describe("BUD-01@poc AC11: the dictionary of MCC", () => {
  it("BUD-01@poc AC11: MCC 5411 is «groceries»; a range, a leading zero and an unknown code are read as the table says", () => {
    expect(keyOfMcc("5411")).toBe("groceries");
    expect(keyOfMcc("5814")).toBe("cafes");
    expect(keyOfMcc("0742")).toBe("pets");
    expect(keyOfMcc("5541")).toBe("fuel");
    expect(keyOfMcc("9999")).toBeNull();
    expect(keyOfMcc("541")).toBeNull();
    expect(keyOfMcc("abcd")).toBeNull();
    expect(keyOfMcc(null)).toBeNull();
  });

  it("BUD-01@poc FR 4: codes added by their ISO 18245 meaning; codes that do not say what the money went on give none", () => {
    const added: Record<string, string[]> = {
      internet: ["4816"],
      transport: ["4789"],
      healthcare: ["4119", "5975", "5976"],
      travel: ["4411", "4582", "7519"],
      entertainment: ["7829", "7841", "7929", "7932", "7933", "7991"],
      sport: ["5940", "7992"],
      beauty: ["5977"],
      garden: ["0780", "5261"],
      hobbies: ["5733", "5946", "5949", "5970"],
      gifts: ["5992"],
      pharmacy: ["5122"],
      children: ["8351"],
      rent: ["6513"],
      repairs: ["7622", "7623", "7629", "7641"],
    };
    for (const [key, codes] of Object.entries(added))
      for (const code of codes) expect([code, keyOfMcc(code)]).toEqual([code, key]);
    // Money transfer, cash, miscellaneous and department or electronics shops; telephone equipment and dance halls or
    // schools mean more than one category.
    for (const code of ["4829", "6010", "6011", "5399", "7399", "5311", "5331", "5732", "4812", "7911"])
      expect([code, keyOfMcc(code)]).toEqual([code, null]);
  });

  it("BUD-01@poc AC11: the keywords of a merchant's name count as words, not as parts of a word", () => {
    expect(keyOfKeyword("SILPO 1234 KYIV")).toBe("groceries");
    expect(keyOfKeyword("Сільпо")).toBe("groceries");
    expect(keyOfKeyword("Silpotech Ltd")).toBeNull();
    expect(keyOfKeyword(null)).toBeNull();
  });
});

describe("BUD-01@poc AC9: the bank's own category", () => {
  it("BUD-01@poc AC9: «Супермаркети» is «groceries» whatever the case, the diacritics and the spaces; an unknown label gives none", () => {
    expect(keyOfBankCategory("Супермаркети")).toBe("groceries");
    expect(keyOfBankCategory("  СУПЕРМАРКЕТИ ")).toBe("groceries");
    expect(keyOfBankCategory("Кафе  і ресторани")).toBe("cafes");
    expect(keyOfBankCategory("Невідома категорія банку")).toBeNull();
    expect(keyOfBankCategory(null)).toBeNull();
  });
});

describe("IMP-01@poc FR 17: the bank's interest of a loan", () => {
  it("IMP-01@poc FR 17: «відсотки» in the text of a charge is «loan-interest»; a credited interest or a row without an amount gives none", () => {
    expect(keyOfImportKeyword("Нараховані відсотки за кредитом", "-420.00", true)).toBe("loan-interest");
    expect(keyOfImportKeyword("Loan interest", "-12.50", true)).toBe("loan-interest");
    expect(keyOfImportKeyword("Відсотки на залишок", "3.10", true)).toBeNull();
    expect(keyOfImportKeyword("Відсотки", null, true)).toBeNull();
    // A card, a current account: not a loan statement (IMP-01 FR 17, lead decision).
    expect(keyOfImportKeyword("Нараховані відсотки", "-420.00", false)).toBeNull();
    // Other keywords do not depend on the sign.
    expect(keyOfImportKeyword("Сільпо", "20.00", false)).toBe("groceries");
  });
});
