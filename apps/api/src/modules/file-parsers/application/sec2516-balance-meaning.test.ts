import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/** Security review of #2516 (#2492), IMP-17@poc FR 3: each condition of `balanceUnclear` on its own. Synthetic only. */
const HEADER = "Дата;Опис;Сума;Залишок";
const read = (lines: readonly string[], statement: StatementOptions = {}) =>
  parseStatement(new TextEncoder().encode(lines.join("\n")), { delimiter: ";" }, statement).checks;
const card: StatementOptions = {
  account: { currencies: ["EUR"], multiCurrency: false, kind: "credit-card" },
};

describe("IMP-17@poc FR 3: the conditions of a balance of unknown meaning", () => {
  it("IMP-17@poc FR 3: a credit card's labelled closing debt the chain does not confirm is marked", () => {
    const { bounds } = read(
      [
        "Дата;Сума;Опис",
        "01.03.2026;-10,00;Магазин",
        "02.03.2026;-5,00;Кафе",
        "Кінцевий залишок:;515,00 EUR",
      ],
      card,
    );
    expect(bounds).toMatchObject({ closing: "515.00", balanceUnclear: true });
  });

  it("IMP-17@poc FR 3: a file that shows a card, most rows positive, is marked without the account's kind", () => {
    const rows = [
      HEADER,
      "01.03.2026;Магазин;10,00;510,00",
      "02.03.2026;Кафе;5,00;515,00",
      "03.03.2026;Повернення;-3,00;512,00",
    ];
    expect(read(["Картка: 4111 **** **** 1111", ...rows]).bounds).toMatchObject({ balanceUnclear: true });
    expect(read(rows).bounds).not.toHaveProperty("balanceUnclear");
  });

  it("IMP-17@poc FR 3: a balance from zero, most rows positive, is marked; a sign the recipe chose is not questioned", () => {
    const rows = [
      HEADER,
      "01.03.2026;Магазин;10,00;10,00",
      "02.03.2026;Кафе;5,00;15,00",
      "03.03.2026;Повернення;-3,00;12,00",
    ];
    expect(read(rows).bounds).toMatchObject({ closing: "12.00", balanceUnclear: true });
    const chosen = read(rows, { rules: { sign: { mode: "as-printed" } } } as never);
    expect(chosen.bounds).not.toHaveProperty("balanceUnclear");
  });

  it("IMP-17@poc FR 3: a confirmed card debt with more payments than purchases stays known", () => {
    const { bounds } = read(
      [
        HEADER,
        "01.03.2026;Магазин;-100,00;100,00",
        "02.03.2026;Платіж;5,00;95,00",
        "03.03.2026;Платіж;5,00;90,00",
      ],
      card,
    );
    expect(bounds.closing).toBe("-90.00");
    expect(bounds).not.toHaveProperty("balanceUnclear");
  });
});

describe("IMP-17@poc FR 3: a printed balance of zero or below is money of the account", () => {
  const OWED = [HEADER, "01.03.2026;Платіж;10,00;-500,00", "02.03.2026;Платіж;10,00;-490,00"];
  const current: StatementOptions = {
    account: { currencies: ["EUR"], multiCurrency: false, kind: "current" },
  };

  const known = ({ bounds }: ReturnType<typeof read>, closing: string) => {
    expect(bounds.closing).toBe(closing);
    expect(bounds).not.toHaveProperty("balanceUnclear");
  };

  it("IMP-17@poc FR 3, FIN-12@poc FR 15: money in only on an owing card or an overdrawn account stays known", () => {
    for (const statement of [card, current, {}]) known(read(OWED, statement), "-490.00");
    const cleared = [HEADER, "01.03.2026;Платіж;10,00;-5,00", "02.03.2026;Платіж;5,00;0,00"];
    known(read(cleared, card), "0.00");
  });

  it("IMP-17@poc FR 3: a negative total of positive amounts, or one from zero, stays unknown", () => {
    for (const rows of [
      ["01.03.2026;Магазин;10,00;-10,00", "02.03.2026;Кафе;5,00;-15,00"],
      ["01.03.2026;А;5,00;5,00", "02.03.2026;Б;5,00;10,00", "03.03.2026;В;-100,00;-90,00"],
    ])
      expect(read([HEADER, ...rows]).bounds).toMatchObject({ balanceUnclear: true });
  });
});
