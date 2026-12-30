import { describe, expect, it } from "vitest";
import { findAmountInPaste, readAmountText } from "./amountText.ts";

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
