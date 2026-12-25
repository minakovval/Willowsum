import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/** IMP-08@main-flows FR 6: «Транзакцій» of a file with several accounts counts the rows read, as for one. Synthetic. */
const parse = (lines: readonly string[]) => parseStatement(new TextEncoder().encode(lines.join("\n")), {});
const counts = (out: ReturnType<typeof parse>) =>
  out.checks.accounts?.accounts.map((a) => [a.name, a.rowCount]);
const read = (out: ReturnType<typeof parse>) =>
  out.events.events.filter((e) => e.account !== undefined && e.date !== null && e.legs.length > 0).length;
const total = (out: ReturnType<typeof parse>) =>
  out.checks.accounts!.accounts.reduce((n, a) => n + a.rowCount, 0);

describe("IMP-08@main-flows FR 6: the count of an account of a file with several", () => {
  it("IMP-08@main-flows FR 6: a row without a date or an amount is not counted", () => {
    const out = parse([
      "Дата;Рахунок;Опис;Сума",
      "13.03.2026;Моно чорна;Кава;-45,00",
      "14.03.2026;Готівка;Ринок;-120,50",
      ";Моно чорна;Без дати;-10,00",
      "15.03.2026;Моно чорна;Без суми;",
      "16.03.2026;Моно чорна;Аптека;-80,00",
    ]);
    expect(counts(out)).toEqual([
      ["Моно чорна", 2],
      ["Готівка", 1],
    ]);
    expect(total(out)).toBe(read(out));
  });

  it("IMP-08@main-flows FR 6: the wide format counts the events read of each column", () => {
    const out = parse([
      "Дата;Моно чорна;Готівка",
      "13.03.2026;-45,00;",
      "14.03.2026;;-120,50",
      ";-7,00;",
      "15.03.2026;1 200,00;-3,00",
      "16.03.2026;;-30,00",
    ]);
    expect(counts(out)).toEqual([
      ["Моно чорна", 2],
      ["Готівка", 3],
    ]);
    expect(total(out)).toBe(read(out));
  });
});
