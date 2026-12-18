import { describe, expect, it } from "vitest";
import { xlsx } from "../../file-storage/synthetic-files.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-06@main-flows AC1: an XLSX table with the columns of a user's own sheet. Synthetic rows only. */
const BOOK = xlsx({
  rows: [
    ["Дата", "Сума", "Рахунок", "Категорія", "Нотатка"],
    ["02.11.2025", "-1284,60", "Моно чорна", "Продукти", "Тижневі закупи"],
    ["03.11.2025", "-45,00", "Готівка", "Кафе", "Обід"],
    ["04.11.2025", "-30,00", "готівка", "Кафе", ""],
    ["05.11.2025", "-80,00", "Моно чорна", "Аптека", "Ліки"],
  ],
});

describe("IMP-06@main-flows AC1: the columns of an XLSX are read by their roles", () => {
  it("IMP-06@main-flows AC1: «Дата», «Сума», «Рахунок», «Категорія», «Нотатка» — the row of 2 Nov 2025, −1 284,60 has its account, its category and its note from the file", () => {
    const out = parseStatement(new Uint8Array(BOOK));
    const roles = out.analysis.columns.map((c) => c.role.chosen.value);
    expect(roles.slice(0, 2)).toEqual(["date", "amount"]);
    // The category column is the user's own; the note is read as the row's text (the engine has no role of its own for it).
    expect(out.checks.userColumns).toEqual([{ column: 4, role: "category" }]);
    expect(out.checks.accounts?.accounts.map((a) => [a.name, a.source, a.rowCount])).toEqual([
      ["Моно чорна", "column", 2],
      ["Готівка", "column", 2],
    ]);
    const first = out.events.events[0]!;
    expect(first).toMatchObject({ date: "2025-11-02", account: "a0", category: "Продукти" });
    expect(first.legs[0]!.amount).toBe("-1284.60");
    expect(first.description).toContain("Тижневі закупи");
  });
});
