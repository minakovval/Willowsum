import { describe, expect, it } from "vitest";
import { findAmountInPaste, readAmountText, oneLine } from "./amountText.ts";

const read = (text: string, currency = "EUR", locale: "uk" | "en" = "uk") =>
  readAmountText(text, locale, 2, currency);
const find = (text: string, currency = "EUR", locale: "uk" | "en" = "uk") =>
  findAmountInPaste(text, locale, 2, currency);
const taken = (value: string) => ({ kind: "taken", value });

describe("CMP-02@ds: the field's own currency beside an amount", () => {
  it("CMP-02@ds AC19: «12,50 €», «€12.50», «12,50 EUR», «12,50 євро» and «1 250,00 грн» are amounts of their own currency", () => {
    for (const text of ["12,50 €", "€12.50", "12,50 EUR", "12,50 eur", "12,50 євро", "€ 12,50"]) {
      expect(read(text), text).toEqual({ value: "12.50", problem: null });
      expect(read(text, "EUR", "en"), text).toEqual({ value: "12.50", problem: null });
    }
    expect(read("1 250,00 грн", "UAH")).toEqual({ value: "1250.00", problem: null });
    expect(read("1 250,00 грн.", "UAH")).toEqual({ value: "1250.00", problem: null });
    expect(read("1.250,00 €")).toEqual({ value: "1250.00", problem: null });
    expect(read("€1,250.00")).toEqual({ value: "1250.00", problem: null });
    expect(read("-€12.50")).toEqual({ value: "-12.50", problem: null });
    expect(read("$5", "CAD")).toEqual({ value: "5.00", problem: null });
  });

  it("CMP-02@ds EC1: without the sign the text is read as before, and too many digits stay the «places» problem", () => {
    expect(read("12,50", "EUR", "en")).toEqual({ value: null, problem: "invalid" });
    expect(read("12,345 €")).toEqual({ value: null, problem: "places" });
    expect(read("")).toEqual({ value: null, problem: null });
    for (const text of ["abc", "€", "12 € 13", "12 грнн"])
      expect(read(text, "UAH").problem, text).not.toBeNull();
  });

  it("CMP-02@ds AC22: another currency is never taken for the field's", () => {
    for (const text of ["100 USD", "$100", "100 доларів", "US$100", "100 грн"])
      expect(read(text), text).toEqual({ value: null, problem: "currency" });
    expect(find("Разом 100 USD за договором")).toEqual({ kind: "currency" });
    expect(find("100 USD")).toEqual({ kind: "currency" });
    expect(read("100 USD", "CAD").problem).toBe("currency");
  });
});

describe("CMP-02@ds: the amount in a longer pasted text", () => {
  it("CMP-02@ds AC21: «Сума 1 250,00 грн, договір № 48» gives 1 250,00", () => {
    expect(find("Сума 1 250,00 грн, договір № 48", "UAH")).toEqual(taken("1250.00"));
    expect(find("До сплати:\n1 250,00\nОтримувач ТОВ «Вода»", "UAH")).toEqual(taken("1250.00"));
    expect(find("Total €1,250.00, ref 48", "EUR", "en")).toEqual(taken("1250.00"));
    expect(find("Рахунок 48 від 12.05.2026 на 300 грн", "UAH")).toEqual(taken("300.00"));
  });

  it("CMP-02@ds FR 12: a minus before the amount is kept", () => {
    expect(find("Списання -1 250,00 грн, картка", "UAH")).toEqual(taken("-1250.00"));
    expect(find("Списання \u22121 250,00 грн, картка", "UAH")).toEqual(taken("-1250.00"));
  });

  it("CMP-02@ds AC23: two different amounts or none are not guessed", () => {
    for (const text of [
      "1 250,00 грн і комісія 5,00 грн",
      "договір № 48 на 2 роки",
      "знижка 12,50 %",
      "від 12.05.2026",
      "№ 48 250,00 грн",
      "рахунок 12",
    ])
      expect(find(text, "UAH"), text).toEqual({ kind: "none" });
    expect(find("1 250,00 грн (1 250,00)", "UAH")).toEqual(taken("1250.00"));
  });

  it("CMP-02@ds EC2: a number, or one amount of the field's currency, is pasted as it is", () => {
    for (const text of ["1 250,00", "12.5", "-3", "12,50 €", "€12.50", "привіт"])
      expect(find(text), text).toBeNull();
  });
});

describe("CMP-02@ds: a pasted value is never changed silently", () => {
  it("CMP-02@ds EC1, FR 11: three digits after the only separator are never cut", () => {
    for (const [text, currency] of [
      ["1.250 €", "EUR"],
      ["€1.250", "EUR"],
      ["1,250 €", "EUR"],
      ["1.000 грн", "UAH"],
      ["$1,250", "USD"],
      ["1,000 $", "USD"],
    ] as const)
      expect(read(text, currency), text).toEqual({ value: null, problem: "places" });
    expect(read("€1,250", "EUR", "en")).toEqual({ value: "1250.00", problem: null });
    expect(read("€1.250", "EUR", "en")).toEqual({ value: null, problem: "places" });
    expect(find("Сума 1.250 €, дякуємо")).toEqual({ kind: "none" });
    expect(find("Total $1,500 due", "USD")).toEqual({ kind: "none" });
  });

  it("CMP-02@ds AC21, FR 12: apostrophe grouping and every Unicode space keep the whole number", () => {
    for (const mark of ["'", "\u2019", "\u02bc"]) {
      expect(read(`1${mark}250.00 CHF`, "CHF"), mark).toEqual({ value: "1250.00", problem: null });
      expect(read(`CHF 1${mark}250.00`, "CHF"), mark).toEqual({ value: "1250.00", problem: null });
      expect(read(`1${mark}250.00`, "CHF"), mark).toEqual({ value: "1250.00", problem: null });
      expect(find(`Total 1${mark}250.00`, "CHF"), mark).toEqual(taken("1250.00"));
    }
    for (const space of ["\u2009", "\u2007", "\u00a0", "\u202f", "\u3000"])
      expect(find(`Сума 1${space}250,00 €`), space).toEqual(taken("1250.00"));
    expect(find("Рахунок 48\n250,00 грн", "UAH")).toEqual(taken("250.00"));
  });

  it("CMP-02@ds AC23, FR 12: a part of a number, a scaled number and a range are not taken", () => {
    for (const text of [
      "€1.25M",
      "€2.50 млн",
      "1,50 млн €",
      "€ 5k",
      "Всього 12'5 €",
      "Ціна 100-200 €",
      "Ціна 100–200 €",
      "Ціна 100 — 200 €",
      "Price €100-200",
      "Price 100,00 - 200 today",
    ])
      expect(find(text), text).toEqual({ kind: "none" });
  });

  it("CMP-02@ds AC21, FR 12: the minus is not lost, and a dash after a letter is no minus", () => {
    for (const dash of ["-", "\u2212", "\u2013", "\u2012"]) {
      expect(find(`Баланс: ${dash}1 250,00 €`), dash).toEqual(taken("-1250.00"));
      expect(find(`Баланс:${dash}12,50 €`), dash).toEqual(taken("-12.50"));
      expect(find(`Refund €${dash}12,50 ok`), dash).toEqual(taken("-12.50"));
      expect(read(`${dash}12,50 €`), dash).toEqual({ value: "-12.50", problem: null });
    }
    expect(find("Refund -US$12.50 ok", "USD")).toEqual(taken("-12.50"));
    expect(find("Картка *1234 -12,50 €")).toEqual(taken("-12.50"));
    expect(find("Разом-12,50 €")).toEqual(taken("12.50"));
  });

  it("CMP-02@ds AC22, FR 12: a shared sign with another currency's code or prefix is another currency", () => {
    for (const text of ["$100 CAD", "$100.00 AUD", "CAD $100", "C$100", "HK$100.00", "R$ 100,00", "NZ$100"])
      expect(find(text, "USD"), text).toEqual({ kind: "currency" });
    expect(read("US$100", "USD")).toEqual({ value: "100.00", problem: null });
    expect(find("Total US$100.00 USD", "USD")).toEqual(taken("100.00"));
    expect(read("C$100", "CAD")).toEqual({ value: "100.00", problem: null });
  });

  it("CMP-02@ds AC22, FR 12: the usual word or lower-case code of another currency is another currency", () => {
    for (const word of ["крон", "рублів", "руб.", "лв", "лей", "kr", "Ft", "Fr.", "zloty", "₸", "sek"])
      expect(find(`Сума 100,00 ${word}`), word).toEqual({ kind: "currency" });
    expect(read("100,00 kr", "SEK")).toEqual({ value: "100.00", problem: null });
    expect(find("Разом 100,00 € all inclusive")).toEqual(taken("100.00"));
  });

  it("CMP-02@ds EC2, FR 12: «дд.мм» without a currency is a date, not a sum", () => {
    expect(find("Рахунок від 31.12 на суму 500")).toEqual({ kind: "none" });
    expect(find("Рахунок від 31.12, сума 500,00")).toEqual(taken("500.00"));
    expect(find("Разом за договором 31.12 €")).toEqual(taken("31.12"));
  });

  it("CMP-02@ds FR 12: a paste over 2000 characters is not searched", () => {
    expect(find(`Сума 5,00 € ${"а".repeat(1987)}`)).toEqual(taken("5.00"));
    expect(find(`Сума 5,00 € ${"а".repeat(1989)}`)).toEqual({ kind: "none" });
    expect(read(`100 USD ${"а".repeat(2000)}`)).toEqual({ value: null, problem: "invalid" });
  });
});

describe("CMP-02@ds: what a paste must not change", () => {
  it("CMP-02@ds FR 11: «$.50» is 0.50, never 50.00", () => {
    for (const locale of ["uk", "en"] as const) {
      expect(readAmountText("$.50", locale, 2, "USD")).toEqual({ value: "0.50", problem: null });
      expect(readAmountText("-$.50", locale, 2, "USD")).toEqual({ value: "-0.50", problem: null });
      expect(readAmountText("€.99", locale, 2, "EUR")).toEqual({ value: "0.99", problem: null });
      for (const text of ["USD.50", "USD.5"])
        expect(readAmountText(text, locale, 2, "USD").value, text).toBeNull();
      expect(readAmountText("Fr.100.00", locale, 2, "CHF").value).toBe("100.00");
    }
    expect(readAmountText("Fr. 50", "uk", 2, "CHF").value).toBe("50.00");
  });

  it("CMP-02@ds AC22: a four-letter code and an unlisted sign are another currency", () => {
    for (const text of ["100,00 USDT", "USDT 100,00", "100,00 USDC", "100,00 ₾", "₿ 1,25"])
      expect(find(text), text).toEqual({ kind: "currency" });
    expect(find("$100.00 USDT", "USD")).toEqual({ kind: "currency" });
  });

  it("CMP-02@ds FR 12: a multiplier after a space or in its usual short form is not dropped", () => {
    for (const text of [
      "€1.25 M",
      "€5 K",
      "1.25 € M",
      "1,25 Mio. €",
      "1,25 Mrd €",
      "€1.25MM",
      "€1.25 bln",
      "€1.25 трлн",
    ])
      expect(find(text), text).toEqual({ kind: "none" });
    expect(find("Разом 100,00 € к оплаті", "EUR")).toEqual({ kind: "taken", value: "100.00" });
  });
});

describe("CMP-02@ds: when a reading is in doubt, nothing is taken", () => {
  const none = { kind: "none" };

  it("CMP-02@ds AC23, FR 12: two columns or lines are never one grouped number", () => {
    for (const text of ["2\t250,00 €", "48\n250,00 €", "48\r\n250,00", "48\n250", "€2\n250"])
      expect(find(text), JSON.stringify(text)).toEqual(none);
    expect(find("250,00 €\n")).toBeNull();
  });

  it("CMP-02@ds AC23, FR 12: numbers joined by another sign give nothing", () => {
    for (const text of [
      "10/20 €",
      "10 / 20 €",
      "100…200 €",
      "100..200 €",
      "€100…200",
      "100,00 € .. 200",
      "100~200 €",
      "12:30 €",
      "1·250,00 €",
      "1\u200b250,00 €",
    ])
      expect(find(text), text).toEqual(none);
    expect(find("Баланс:-12,50 €")).toEqual(taken("-12.50"));
    expect(find("Сума: 100,00 €")).toEqual(taken("100.00"));
  });

  it("CMP-02@ds AC23, FR 12: a minus written another way never becomes a plus", () => {
    for (const text of [
      "($100.00)",
      "$(100.00)",
      "(100.00)",
      "Разом (100,00 €)",
      "$100.00-",
      "100,00 € -",
      "100,00- €",
      "—12,50 €",
      "Баланс: —€12,50",
      "\uff0d12,50 €",
    ])
      expect(find(text, text.includes("$") ? "USD" : "EUR"), text).toEqual(none);
    for (const text of ["Баланс: \u2212 12,50 €", "Баланс: \u2212 € 12,50"])
      expect(find(text), text).toEqual(taken("-12.50"));
    for (const dash of ["-", "\u2013", "\u2014"])
      expect(find(`Разом ${dash} 100,00 €`), dash).toEqual(taken("100.00"));
  });

  it("CMP-02@ds AC23, FR 12: a «k» after a space is a multiplier", () => {
    for (const text of ["€5 k", "5 € k", "Разом 1,25 k €"]) expect(find(text), text).toEqual(none);
    expect(find("100,00 € к оплаті")).toEqual(taken("100.00"));
  });

  it("CMP-02@ds AC22, FR 12: the usual words of more currencies of the registry", () => {
    for (const word of ["тенге", "форинт", "форинтів", "лір", "лари", "левів", "єн", "юанів", "шекелів"])
      expect(find(`Сума 100,00 ${word}`), word).toEqual({ kind: "currency" });
    expect(read("100,00 тенге", "KZT")).toEqual({ value: "100.00", problem: null });
  });

  it("CMP-02@ds FR 11: a USDT or USDC field reads its own code and never throws", () => {
    for (const currency of ["USDT", "USDC"]) {
      expect(read(`100,00 ${currency}`, currency)).toEqual({ value: "100.00", problem: null });
      expect(read("abc", currency).problem).toBe("invalid");
      expect(find("Сума 100,00 €", currency)).toEqual({ kind: "currency" });
    }
  });
});

describe("CMP-02@ds: a mark that ends with its own point", () => {
  it("CMP-02@ds FR 11: «р.100» in a BYN field is 100, never 0.10", () => {
    expect(readAmountText("р.100", "uk", 2, "BYN")).toEqual({ value: "100.00", problem: null });
    expect(readAmountText("р.50", "uk", 2, "BYN")).toEqual({ value: "50.00", problem: null });
  });
});

describe("CMP-02@ds: rare ways to write a multiplier and a line break", () => {
  it("CMP-02@ds FR 12: «€1.25 MIO» and «€1.25 MRD» are not 1.25", () => {
    for (const text of ["€1.25 MIO", "€1.25 MRD", "€1.25 BLN"]) {
      expect(findAmountInPaste(text, "en", 2, "EUR"), text).toEqual({ kind: "none" });
    }
  });
  it("CMP-02@ds FR 12: two cells split by another line separator are not one number", () => {
    for (const split of ["\u2028", "\u2029", "\v", "\f"]) {
      expect(findAmountInPaste(`Рахунок 48${split}250,00 €`, "uk", 2, "EUR")).toEqual({
        kind: "taken",
        value: "250.00",
      });
      expect(findAmountInPaste(`48${split}250,00 €`, "uk", 2, "EUR")).toEqual({ kind: "none" });
    }
  });
});

describe("CMP-02@ds: a field with no currency of its own (a filter)", () => {
  it("CMP-02@ds FR 17: takes one amount in any currency, by the same rules", () => {
    const paste = (text: string) => findAmountInPaste(text, "uk", 2, null);
    expect(paste("Сума 1 250,00 грн")).toEqual({ kind: "taken", value: "1250.00" });
    expect(paste("Разом 100,00 USDT")).toEqual({ kind: "taken", value: "100.00" });
    expect(readAmountText("$.50", "uk", 2, null)).toEqual({ value: "0.50", problem: null });
    for (const text of ["€1.25 M", "10–20 €", "48\t250,00 €", "10,00 € та 12,00 $"]) {
      expect(paste(text), text).toEqual({ kind: "none" });
    }
  });
});

describe("CMP-02@ds FR 12: line breaks between cells", () => {
  it("CMP-02@ds AC23: a long run of blank lines or spaces is read in linear time", () => {
    const started = performance.now();
    oneLine(`1${"\n".repeat(100_000)}a`);
    oneLine(`1${" ".repeat(100_000)}\n`);
    findAmountInPaste(`1${"\n".repeat(100_000)}a`, "uk", 2, "EUR");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each([
    ["48\n250", "48 / 250"],
    ["48 \r\n\r\n -250", "48  /  -250"],
    ["48,\t.5", "48, / .5"],
    ["1\n \n2", "1 /   2"],
    ["грн\n250", "грн 250"],
  ])("CMP-02@ds AC23: «%j» keeps two cells apart", (text, line) => {
    expect(oneLine(text)).toBe(line);
  });

  it("CMP-02@ds AC31: with any currency «all» and «top» are words, not lek and paʻanga (FR 17)", () => {
    for (const text of ["Order 48 all items 12.50", "Total 48 top 12.50"])
      expect(findAmountInPaste(text, "en", 2, null), text).toEqual({ kind: "taken", value: "12.50" });
  });
});
