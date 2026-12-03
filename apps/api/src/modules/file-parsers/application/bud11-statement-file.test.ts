import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * BUD-11@PoC FR 5, edge cases 4 and 5: a statement file loaded through the account's «Імпорт виписки» — its columns are
 * recognised by Ukrainian and English headers (date, amount or «списання» and «зарахування», counterparty, description,
 * category); a file whose headers say nothing leaves every column to its content, so the user maps them by hand in the
 * rules editor (IMP-09, apps/web/src/importRules/imp09-rules.test.tsx); a file with «;» and a decimal comma is read
 * exactly. Synthetic rows only.
 */
const EUR = { account: { currencies: ["EUR"], multiCurrency: false } } as const;
const csv = (rows: readonly (readonly string[])[], delimiter = ";") =>
  Buffer.from(rows.map((r) => r.join(delimiter)).join("\r\n") + "\r\n", "utf8");
const parse = (rows: readonly (readonly string[])[], delimiter = ";") =>
  parseStatement(csv(rows, delimiter), {}, EUR);

const roles = (p: ReturnType<typeof parse>) => p.analysis.columns.map((c) => c.role.chosen.value);
const byHeader = (p: ReturnType<typeof parse>) =>
  p.analysis.columns.map((c) => c.role.evidence.some((e) => e.code === "header-word"));

describe("BUD-11@PoC FR 5: the columns of a statement by their headers", () => {
  it("BUD-11@PoC FR 5: Ukrainian and English headers name the same roles — date, amount, counterparty, description, the bank's category", () => {
    const rows = [
      ["14.03.2026", "-85,00", "Магазин Тест", "Продукти на тиждень", "Супермаркети"],
      ["15.03.2026", "-20,00", "Аптека Тест", "Ліки", "Аптеки"],
    ];
    const uk = parse([["Дата", "Сума", "Контрагент", "Опис", "Категорія банку"], ...rows]);
    const en = parse([["Date", "Amount", "Counterparty", "Description", "Bank category"], ...rows]);
    expect(roles(uk)).toEqual(["date", "amount", "counterparty", "description", "bank-category"]);
    expect(roles(en)).toEqual(roles(uk));
    expect(byHeader(uk).slice(0, 4)).toEqual([true, true, true, true]);
    expect(byHeader(en).slice(0, 4)).toEqual([true, true, true, true]);
  });

  it("BUD-11@PoC FR 5: «Списання» and «Зарахування» are two columns of one amount — an expense negative, an income positive", () => {
    const p = parse([
      ["Дата", "Списання", "Зарахування", "Опис"],
      ["14.03.2026", "85,00", "", "Магазин Тест"],
      ["15.03.2026", "", "1200,00", "Зарплата Тест"],
    ]);
    expect(roles(p).slice(0, 3)).toEqual(["date", "debit", "credit"]);
    expect(p.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-85.00", "1200.00"]);
  });

  it("BUD-11@PoC EC4: headers that name nothing — no column is recognised by its header, so the roles are the user's to map by hand", () => {
    const p = parse([
      ["Поле 1", "Поле 2", "Поле 3"],
      ["14.03.2026", "-85,00", "Магазин Тест"],
      ["15.03.2026", "-20,00", "Аптека Тест"],
    ]);
    expect(byHeader(p)).toEqual([false, false, false]);
  });

  it("BUD-11@PoC EC5: «;» between the cells and a decimal comma — the amounts are read exactly, a thousands space too", () => {
    const p = parse([
      ["Дата", "Сума", "Опис"],
      ["14.03.2026", "-1 234,56", "Магазин Тест"],
      ["15.03.2026", "0,05", "Відсотки"],
      ["16.03.2026", "-85,10", "Кава"],
    ]);
    expect(p.reading.delimiter.chosen.delimiter).toBe(";");
    expect(p.analysis.numbers?.chosen.value.decimalSeparator).toBe(",");
    expect(p.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-1234.56", "0.05", "-85.10"]);
  });
});
