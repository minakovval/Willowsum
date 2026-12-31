// CMP-02@ds FR 18: the IBAN or the card tail of pasted details. Published or computed test numbers only.
import { describe, expect, it } from "vitest";
import { ibanValid, luhnValid } from "./newAccount.ts";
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
  ])("CMP-02@ds AC33: only the IBAN is taken from «%s»", (text) => {
    expect(findAccountNumberInPaste(text)).toEqual(iban);
  });

  it.each([
    "4111111111111111",
    "4111 1111 1111 1111",
    "4111-1111-1111-1111",
    "Картка 4111 1111 1111 1111 12/27, ПРИКЛАД",
    "card4111111111111111",
    "№ 48 4111 1111 1111 1111 12 27",
  ])("CMP-02@ds AC34: of the card «%s» only the last 4 digits are taken", (text) => {
    expect(findAccountNumberInPaste(text)).toEqual({ kind: "card", last4: "1111" });
  });

  it.each([
    [`${IBAN} або DE89 3704 0044 0532 0130 00`, false],
    ["4111 1111 1111 1111 і 5555 5555 5555 4444", true],
    ["IBAN UA213223130000026007233566002, банк", false],
    ["IBAN UA213223130000026007233566002, картка 4111111111111111", true],
  ])("CMP-02@ds AC35: «%s» — nothing is guessed", (text, hasCard) => {
    expect(findAccountNumberInPaste(text)).toEqual({ kind: "unclear", hasCard });
  });

  it.each(["4417", IBAN, SPACED, "26007233566001", "UA213223130000026007233566002", "мій рахунок"])(
    "CMP-02@ds FR 18: «%s» needs no help",
    (text) => {
      expect(findAccountNumberInPaste(text)).toBeNull();
    },
  );

  it("CMP-02@ds AC34: no card number is found inside an IBAN", () => {
    expect(cardNumbersIn(SPACED)).toEqual([]);
    expect(cardNumbersIn("4111 1111 1111 1111")).toEqual(["4111111111111111"]);
  });
});

describe("CMP-02@ds FR 18: a card number is no IBAN", () => {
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

describe("CMP-02@ds FR 18: a dash with spaces does not hide a card", () => {
  it.each(["4111 - 1111 - 1111 - 1111", "4111 – 1111 – 1111 – 1111"])("«%s»", (text) => {
    expect(findAccountNumberInPaste(text)).toEqual({ kind: "card", last4: "1111" });
  });
});

describe("CMP-02@ds FR 18: an account number is not cut to four digits of a card", () => {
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

describe("CMP-02@ds FR 18: digits before a dashed card do not hide it", () => {
  const card = "4111 - 1111 - 1111 - 1111";

  it.each([
    "2 - ",
    "1. ",
    "№ 1. ",
    "12/27 - ",
    "1227 - ",
    "01.12.2026 - ",
    "Card No12 - ",
    "0501234567 - ",
    "Картка 2 - ",
  ])("«%s»", (before) => {
    expect(cardNumbersIn(before + card)).toEqual(["4111111111111111"]);
    expect(findAccountNumberInPaste(before + card)).toEqual({ kind: "card", last4: "1111" });
  });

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

  it("a card between a date and its expiry is found, though the groups look like a Polish account", () => {
    for (const text of ["01.12.2026 4111 1111 1111 1111 1227", `01.12.2026 - ${card} - 1227`])
      expect(cardNumbersIn(text), text).toEqual(["4111111111111111"]);
  });

  it("a dashed German IBAN whose groups pass the card check is no card", () => {
    const ibans = [...Array(5000).keys()].map(
      (n) => `DE${String(2 + (n % 97)).padStart(2, "0")}37040044053201${String(n).padStart(4, "0")}`,
    );
    const iban = ibans.find((x) => ibanValid(x) && luhnValid(x.slice(4, 20))) ?? "";
    expect(ibanValid(iban)).toBe(true);
    expect(cardNumbersIn((iban.match(/.{1,4}/g) ?? []).join(" - "))).toEqual([]);
  });
});

describe("CMP-02@ds FR 18: a card printed right after letters is no IBAN, whatever follows it", () => {
  const spaced = (card: string, by: string) => (card.match(/.{4}/g) ?? []).join(by);
  const cards = [...Array(40000).keys()]
    .map((n) => `5555${String((n * 7919 * 104729) % 10 ** 12).padStart(12, "0")}`)
    .filter((card) => luhnValid(card));

  it.each<[string, (card: string) => string]>([
    ["name", (c) => `CARD${c} IVAN PETRENKO`],
    ["expiry", (c) => `VISA${spaced(c, " ")} 12/27`],
    ["expiry and more", (c) => `MASTERCARD${spaced(c, "-")} 1227 100`],
    ["amount, as long as an IBAN of Monaco", (c) => `MC${spaced(c, " ")} 1500.00 UAH`],
    ["spaced dashes", (c) => `Card No${spaced(c, " - ")}`],
    ["spaced dashes after a country code", (c) => `UA${spaced(c, " - ")} 12/27`],
  ])("%s", (_, written) => {
    const kept = cards.filter((card) => {
      const found = findAccountNumberInPaste(written(card));
      return found?.kind !== "card" || found.last4 !== card.slice(-4);
    });
    expect(kept.length).toBe(0);
  });

  it("valid IBANs, solid or in fours, are still taken", () => {
    const wrong: string[] = [];
    for (const [country, length] of [
      ["NO", 11],
      ["BE", 12],
      ["DK", 14],
      ["DE", 18],
      ["UA", 25],
      ["SA", 20],
    ] as const)
      for (let n = 1; n <= 300; n++) {
        const rest = String(n * 7919 * 104729)
          .padStart(length, "1")
          .slice(-length);
        const check = [...Array(100).keys()].map((c) => String(c).padStart(2, "0"));
        const number = `${country}${check.find((c) => ibanValid(`${country}${c}${rest}`)) ?? ""}${rest}`;
        for (const text of [number, (number.match(/.{1,4}/g) ?? []).join(" ")]) {
          const found = findAccountNumberInPaste(`IBAN: ${text}, банк`);
          if (found?.kind !== "iban" || found.number !== number) wrong.push(text);
        }
      }
    expect(wrong).toEqual([]);
  });

  it("letters that end like a country code, then a card with its expiry", () => {
    expect(findAccountNumberInPaste("PLAT4111100000000758 12 27")).toEqual({ kind: "card", last4: "0758" });
  });

  it.each(["\u200b", "\u00ad", "\u2060"])("marks no one sees do not hide a card (%j)", (mark) => {
    expect(findAccountNumberInPaste(spaced("4111111111111111", mark))).toEqual({
      kind: "card",
      last4: "1111",
    });
  });
});
