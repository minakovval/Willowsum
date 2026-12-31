// CMP-02@ds FR 17: the IBAN or the card tail of pasted details. Published test numbers only.
import { describe, expect, it } from "vitest";
import { cardNumbersIn, findAccountNumberInPaste } from "./numberPaste.ts";

const IBAN = "UA213223130000026007233566001";
const SPACED = "UA21 3223 1300 0002 6007 2335 6600 1";
const iban = { kind: "iban", number: IBAN };

describe("CMP-02@ds: the account number of pasted details", () => {
  it.each([
    `Отримувач: ТОВ «Приклад», IBAN ${IBAN}, код 00000000`,
    `IBAN: ${SPACED} Призначення: оплата № 48`,
    `iban ${SPACED.toLowerCase()} ACME LLC`,
    `${IBAN}\n${SPACED}`,
    `Картка 4111 1111 1111 1111 або ${SPACED}`,
  ])("CMP-02@ds AC31: only the IBAN is taken from «%s»", (text) => {
    expect(findAccountNumberInPaste(text)).toEqual(iban);
  });

  it.each([
    "4111111111111111",
    "4111 1111 1111 1111",
    "4111-1111-1111-1111",
    "Картка 4111 1111 1111 1111 12/27, ПРИКЛАД",
    "card4111111111111111",
    "№ 48 4111 1111 1111 1111 12 27",
  ])("CMP-02@ds AC32: of the card «%s» only the last 4 digits are taken", (text) => {
    expect(findAccountNumberInPaste(text)).toEqual({ kind: "card", last4: "1111" });
  });

  it.each([
    [`${IBAN} або DE89 3704 0044 0532 0130 00`, false],
    ["4111 1111 1111 1111 і 5555 5555 5555 4444", true],
    ["IBAN UA213223130000026007233566002, банк", false],
    ["IBAN UA213223130000026007233566002, картка 4111111111111111", true],
  ])("CMP-02@ds AC33: «%s» — nothing is guessed", (text, hasCard) => {
    expect(findAccountNumberInPaste(text)).toEqual({ kind: "unclear", hasCard });
  });

  it.each(["4417", IBAN, SPACED, "26007233566001", "UA213223130000026007233566002", "мій рахунок"])(
    "CMP-02@ds FR 17: «%s» needs no help",
    (text) => {
      expect(findAccountNumberInPaste(text)).toBeNull();
    },
  );

  it("CMP-02@ds AC32: no card number is found inside an IBAN", () => {
    expect(cardNumbersIn(SPACED)).toEqual([]);
    expect(cardNumbersIn("4111 1111 1111 1111")).toEqual(["4111111111111111"]);
  });
});
