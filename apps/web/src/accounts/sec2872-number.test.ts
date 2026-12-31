// CMP-02@ds FR 17: a card number is never taken for an IBAN. Published or computed test numbers only.
import { describe, expect, it } from "vitest";
import { ibanValid, luhnValid } from "./newAccount.ts";
import { cardNumbersIn, findAccountNumberInPaste } from "./numberPaste.ts";

describe("CMP-02@ds FR 17: a card number is no IBAN", () => {
  it.each(["VISA", "VI", "Card No"])("a card after «%s» that passes the IBAN check by chance", (printed) => {
    const letters = printed.slice(-2).toUpperCase();
    let tried = 0;
    for (let n = 0; tried < 3; n++) {
      const card = `55555555${String(n).padStart(8, "0")}`;
      const read = letters === "NO" ? card.slice(0, 13) : card;
      if (!luhnValid(card) || !ibanValid(letters + read)) continue;
      tried++;
      expect(findAccountNumberInPaste(printed + card)).toEqual({ kind: "card", last4: card.slice(-4) });
    }
  });

  it("a spaced Polish account number without «PL» is not cut to four digits from its middle", () => {
    let tried = 0;
    for (let n = 0; tried < 200; n++) {
      const tail = `10901014${String(n * 7919).padStart(16, "0")}`;
      const check = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]
        .flatMap((a) => [...Array(10).keys()].map((b) => `${a}${b}`))
        .find((c) => ibanValid(`PL${c}${tail}`));
      if (check === undefined) continue;
      tried++;
      expect(findAccountNumberInPaste(`${check} ${tail.match(/.{4}/g)!.join(" ")}`)).toBeNull();
    }
  });
});

describe("CMP-02@ds FR 17: a dash with spaces does not hide a card", () => {
  it.each(["4111 - 1111 - 1111 - 1111", "4111 – 1111 – 1111 – 1111"])("«%s»", (text) => {
    expect(findAccountNumberInPaste(text)).toEqual({ kind: "card", last4: "1111" });
  });
});

describe("CMP-02@ds FR 17: an account number is not cut to four digits of a card", () => {
  const digits = (n: number, length: number) =>
    String((n * 7919 * 104729) % 10 ** length).padStart(length, "0");
  const fours = (text: string) => text.match(/.{1,4}/g) ?? [];
  const ukrainian = (n: number) => {
    const rest = `322313${digits(n, 12)}${digits(n + 7, 7)}`;
    const check = [...Array(100).keys()].map((c) => String(c).padStart(2, "0"));
    return `UA${check.find((c) => ibanValid(`UA${c}${rest}`)) ?? ""}${rest}`;
  };

  it.each<[string, (n: number) => string]>([
    ["Hungarian 8-8-8", (n) => `${digits(n, 8)}-${digits(n + 1, 8)}-${digits(n + 2, 8)}`],
    [
      "Spanish 4 4 2 10",
      (n) => `${digits(n, 4)} ${digits(n + 1, 4)} ${digits(n + 2, 2)} ${digits(n + 3, 10)}`,
    ],
    ["Polish with a typing error", (n) => `61 ${fours(digits(n, 12) + digits(n + 1, 12)).join(" ")}`],
    ["bank code and account", (n) => `МФО 305299. ${digits(n, 10)}`],
    ["Ukrainian IBAN with spaced dashes", (n) => fours(ukrainian(n)).join(" - ")],
  ])("%s", (_, numberOf) => {
    for (let n = 1; n <= 200; n++) expect(findAccountNumberInPaste(numberOf(n)), numberOf(n)).toBeNull();
  });

  it.each([
    "4111 1111 1111 1111 1227 123",
    "4111111111111111 1227",
    "4111 - 1111 - 1111 - 1111 12/27",
    "№ 48 4111 - 1111 - 1111 - 1111",
    "3782 - 822463 - 10005",
    "41111111 11111111",
  ])("but the card «%s» is", (text) => {
    expect(findAccountNumberInPaste(text)).toMatchObject({ kind: "card" });
  });
});

describe("CMP-02@ds FR 17: digits before a dashed card do not hide it", () => {
  const card = "4111 - 1111 - 1111 - 1111";

  it.each(["2 - ", "1. ", "№ 1. ", "12/27 - ", "1227 - ", "01.12.2026 - ", "0501234567 - ", "Картка 2 - "])(
    "«%s»",
    (before) => {
      expect(cardNumbersIn(before + card)).toEqual(["4111111111111111"]);
      expect(findAccountNumberInPaste(before + card)).toEqual({ kind: "card", last4: "1111" });
    },
  );

  it("nor does an IBAN written with spaced dashes", () => {
    expect(cardNumbersIn(`UA21 - 3223 - 1300 - 0002 - 6007 - 2335 - 6600 - 1 - ${card}`)).toEqual([
      "4111111111111111",
    ]);
  });

  it("a dashed number that fails the card check stays an account number", () => {
    expect(findAccountNumberInPaste("4111 - 1111 - 1111 - 1112")).toBeNull();
  });

  it("a dashed card of 19 digits is found", () => {
    const digits = [...Array(10).keys()].map((n) => `400000000000000100${n}`).find(luhnValid) ?? "";
    expect(luhnValid(digits.slice(0, 16))).toBe(false);
    expect(cardNumbersIn((digits.match(/.{1,4}/g) ?? []).join(" - "))).toEqual([digits]);
  });
});
