import { describe, expect, it } from "vitest";
import {
  counterpartyCode,
  identifierCell,
  identifierTail,
  isEdrpou,
  normalIban,
  sameIdentifier,
  shownIdentifier,
} from "./counterparty-identifiers.ts";

/** Every identifier is synthetic: made up, with check digits computed for the test. */
const IBAN = "GB82 WEST 1234 5698 7654 32";
const shown = (value: string, edrpou: boolean) => {
  const code = counterpartyCode({ value, edrpou })!;
  return code.public ? code.value : shownIdentifier(identifierTail(code.value));
};

describe("IMP-01@import FR 24: the counterparty's IBAN and code", () => {
  it("IMP-01@import AC22: an IBAN is kept normalised and shown as its last 4 characters", () => {
    expect(normalIban(IBAN)).toBe("GB82WEST12345698765432");
    expect(normalIban("gb82-west-1234-5698-7654-32")).toBe("GB82WEST12345698765432");
    expect(normalIban("GB83 WEST 1234 5698 7654 32")).toBeNull();
    expect(normalIban("ТОВ Ромашка")).toBeNull();
    expect(normalIban(null)).toBeNull();
    expect(shownIdentifier(identifierTail(normalIban(IBAN)!))).toBe("…5432");
  });

  it("IMP-01@import AC23: a ЄДРПОУ is shown in full, a 10-digit code of a person only by its last 4", () => {
    expect(shown("12345678", true)).toBe("12345678");
    expect(shown("1234567890", true)).toBe("…7890");
  });

  it("IMP-01@import AC27: a DNI and 8 digits with a wrong check digit are personal data", () => {
    expect(shown("00000000T", true)).toBe("…000T");
    expect(shown("12345679", true)).toBe("…5679");
    expect(shown("00000000", true)).toBe("…0000");
  });

  it("IMP-01@import AC28: 8 digits that satisfy the check digit are personal data without a ЄДРПОУ header or bank", () => {
    expect(isEdrpou("12345678")).toBe(true);
    expect(shown("12345678", false)).toBe("…5678");
  });

  it("IMP-01@import AC30: a code shorter than 8 characters shows none of them", () => {
    expect(shown("1234567", true)).toBe("•••");
    expect(shown("12-34-567", false)).toBe("•••");
  });

  it("IMP-01@import FR 24: the check digit of a ЄДРПОУ, both weight rows and the second pass", () => {
    const digit = (seven: string) => [..."0123456789"].filter((d) => isEdrpou(seven + d));
    for (const seven of ["1234567", "3000001", "4555555", "6000001", "9999999"])
      expect(digit(seven)).toHaveLength(1);
    // The first pass gives 10, so the weights grow by 2.
    const second = Array.from({ length: 2000 }, (_, i) => String(1_000_000 + i)).filter(
      (s) => [1, 2, 3, 4, 5, 6, 7].reduce((sum, w, i) => sum + w * Number(s[i]), 0) % 11 === 10,
    );
    expect(second.length).toBeGreaterThan(0);
    for (const s of second) expect(digit(s)).toHaveLength(1);
  });

  it("IMP-01@import FR 24: only a cell that is nothing but an identifier is one", () => {
    expect(identifierCell(IBAN)).toEqual({ iban: "GB82WEST12345698765432" });
    expect(identifierCell(" 1234567890 ")).toEqual({ code: "1234567890" });
    expect(identifierCell("x1234567-l")).toEqual({ code: "X1234567L" });
    for (const name of ["ТОВ Ромашка 12345678", "7777777", "SYNTH CAFE", "", null])
      expect(identifierCell(name)).toBeNull();
    expect(counterpartyCode({ value: "—", edrpou: true })).toBeNull();
    expect(counterpartyCode({ value: "1".repeat(41), edrpou: true })).toBeNull();
  });

  it("IMP-01@import FR 24: two hashes are of the same identifier only when every byte is", () => {
    const hash = Uint8Array.from([1, 2, 3]);
    expect(sameIdentifier(hash, Uint8Array.from([1, 2, 3]))).toBe(true);
    expect(sameIdentifier(hash, Uint8Array.from([1, 2, 4]))).toBe(false);
    expect(sameIdentifier(hash, Uint8Array.from([1, 2]))).toBe(false);
    expect(sameIdentifier(hash, null)).toBe(false);
    expect(sameIdentifier(null, null)).toBe(false);
  });
});
