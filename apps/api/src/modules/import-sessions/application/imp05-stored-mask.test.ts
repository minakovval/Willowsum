import { describe, expect, it } from "vitest";
import { maskLabelled } from "../domain/index.ts";
import { maskText } from "./mask-text.ts";

/**
 * IMP-05 «Бізнес-правила», ENG-05@engine FR 6: the mask of a text the import stores. Every number is synthetic.
 */
const longRun = /\d{5,}/;
const apart = /\d{4}[^\p{L}\d]{1,3}\d{4}/u;

describe("ENG-05@engine FR 6: the text the import stores keeps no full card or account number", () => {
  it.each([
    ["Оплата 4111.1111.2222.3334", "Оплата …3334"],
    ["4111 · 1111 · 2222 · 3334", "… · … · … · 3334"],
    ["Переказ · 41111111 · 22223334", "Переказ · … · …3334"],
    ["На рахунок 26001234567", "На рахунок …4567"],
    ["Картка 4111/1111/2222/3334", "Картка …3334"],
  ])("ENG-05@engine AC 15: «%s» is stored as «%s»", (text, stored) => {
    expect(maskText(text)).toBe(stored);
    expect(maskText(text)).not.toMatch(longRun);
    expect(maskText(text)).not.toMatch(apart);
    // Stored once, masked again by a screen: the same.
    expect(maskText(stored)).toBe(stored);
  });

  it.each([
    "Замовлення 100234 від 15.03.2026",
    "Дзвінок 044 123 45 67",
    "Чек №12345 на суму 1 234 567,89",
    "2026-03-15 10:15 кав'ярня «Вигадка» 125,50",
    "Кафе · Київ · 24 Hour Shop",
    "",
  ])("ENG-05@engine FR 6: the ordinary text «%s» is stored unchanged", (text) => {
    expect(maskText(text)).toBe(text);
  });

  it("ENG-05@engine FR 6: no text stays none", () => {
    expect(maskText(null)).toBeNull();
  });
});

describe("ENG-05@engine AC 15: a number beside its label above the table", () => {
  const masked = (cells: string[]) => maskLabelled(cells, cells);

  it.each([
    [
      ["Рахунок", "26001234567"],
      ["Рахунок", "…4567"],
    ],
    [
      ["Номер картки:", "", "4111 11"],
      ["Номер картки:", "", "…1111"],
    ],
    [
      ["Account", "123-456-789"],
      ["Account", "…6789"],
    ],
  ])("ENG-05@engine AC 15: %j shows %j", (cells, shown) => {
    expect(masked(cells)).toEqual(shown);
  });

  it.each([
    [["Залишок на рахунку", "125000"]],
    [["Сума по картці", "1 250 000"]],
    [["Рахунок", "15.03.2026"]],
    [["Рахунок", "12500,00"]],
    [["Рахунок", "UAH"]],
    [["Клієнт", "26001234567"]],
    [["Рахунок", "1234"]],
  ])("ENG-05@engine FR 6: %j stays", (cells) => {
    expect(masked(cells)).toEqual(cells);
  });
});
