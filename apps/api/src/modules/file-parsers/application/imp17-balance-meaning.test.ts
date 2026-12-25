import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-17@poc FR 3 (#2492): a closing balance whose meaning the file does not show (a card's unconfirmed debt, a balance
 * that may be a debt or a running total) is marked `balanceUnclear`; the checks and the signs stay as they were.
 * Synthetic statements only.
 */
const parse = (lines: readonly string[], statement: StatementOptions = {}) =>
  parseStatement(new TextEncoder().encode(lines.join("\n")), { delimiter: ";" }, statement);
const card: StatementOptions = {
  account: { currencies: ["EUR"], multiCurrency: false, kind: "credit-card" },
};
const HEADER = "Дата;Опис;Сума;Залишок";
const bounds = (rows: readonly string[], statement?: StatementOptions) =>
  parse([HEADER, ...rows], statement).checks.bounds;

const CARD_DEBT = ["01.03.2026;Магазин;10,00;510,00", "02.03.2026;Кафе;5,00;515,00"];
const RUNNING = ["01.03.2026;Магазин;10,00;10,00", "02.03.2026;Кафе;5,00;15,00"];

describe("IMP-17@poc FR 3: the closing balance whose meaning is not known", () => {
  it("IMP-17@poc FR 3: a card statement whose balance grows with each purchase, the account a credit card or without a kind", () => {
    for (const statement of [card, undefined])
      expect(bounds(CARD_DEBT, statement)).toMatchObject({ closing: "515.00", balanceUnclear: true });
  });

  it("IMP-17@poc FR 3: a running total from zero", () => {
    expect(bounds(RUNNING)).toMatchObject({ closing: "15.00", balanceUnclear: true });
  });

  it("IMP-17@poc FR 3: a card balance the chain confirms as debt is the closing with its sign, not marked", () => {
    const read = bounds(["01.03.2026;Магазин;-10,00;510,00", "02.03.2026;Кафе;-5,00;515,00"], card);
    expect(read.closing).toBe("-515.00");
    expect(read).not.toHaveProperty("balanceUnclear");
  });

  it("IMP-17@poc FR 3: an account statement with money in and out, also one that starts from zero, is not marked", () => {
    for (const rows of [
      ["01.03.2026;Магазин;-10,00;990,00", "02.03.2026;Зарплата;50,00;1040,00"],
      ["01.03.2026;Зарплата;50,00;50,00", "02.03.2026;Магазин;-20,00;30,00", "03.03.2026;Кафе;-5,00;25,00"],
    ])
      expect(bounds(rows)).not.toHaveProperty("balanceUnclear");
  });

  it("IMP-17@poc FR 3: both signs but mostly positive amounts are marked on a credit card and from zero, not on an account that had a balance", () => {
    const from = (opening: number) => [
      `01.03.2026;Зарплата;1000,00;${opening + 1000},00`,
      `02.03.2026;Подарунок;50,00;${opening + 1050},00`,
      `03.03.2026;Магазин;-20,00;${opening + 1030},00`,
    ];
    expect(bounds(from(0))).toMatchObject({ closing: "1030.00", balanceUnclear: true });
    expect(bounds(from(2000), card)).toMatchObject({ closing: "3030.00", balanceUnclear: true });
    expect(bounds(from(2000))).not.toHaveProperty("balanceUnclear");
  });

  it("IMP-17@poc FR 3: a figure the file labels the closing balance is not marked, also beside money in only", () => {
    const read = parse([
      "Вхідний залишок:;5129,99 EUR",
      "Дата;Сума;Опис",
      "31.10.2026;0,01;Відсотки",
      "Кінцевий залишок:;5130,00 EUR",
    ]).checks.bounds;
    expect(read.closing).toBe("5130.00");
    expect(read).not.toHaveProperty("balanceUnclear");
  });
});
