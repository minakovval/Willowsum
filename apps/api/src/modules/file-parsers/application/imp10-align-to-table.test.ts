import { describe, expect, it } from "vitest";
import type { ParseRules } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
const amounts = (lines: readonly string[], rules: ParseRules) =>
  parseStatement(bytes(lines), {}, { rules }).events.events.map((e) => [
    e.date,
    e.legs[0]?.amount,
    e.description,
  ]);

// A table that starts in column A whose first column has no header (a row number), as spreadsheet exports write it.
const INDEXED = [
  ";Дата;Сума;Опис",
  "1;13.03.2026;-120,50;Кава",
  "2;14.03.2026;-5,00;Хліб",
  "3;15.03.2026;300,00;Зарплата",
];
const READ = [
  ["2026-03-13", "-120.50", "Кава"],
  ["2026-03-14", "-5.00", "Хліб"],
  ["2026-03-15", "300.00", "Зарплата"],
];

describe("IMP-10@PoC FR 11: a table not in column A moves the recipe's columns only when its headers stand further right", () => {
  it("IMP-10@PoC FR 11: an empty first header cell with the headers where the recipe expects them moves nothing", () => {
    const rules: ParseRules = {
      columns: [
        { column: 1, role: "ignore", header: "" },
        { column: 2, role: "date", header: "Дата" },
        { column: 3, role: "amount", header: "Сума" },
        { column: 4, role: "description", header: "Опис" },
      ],
    };
    expect(amounts(INDEXED, rules)).toEqual(READ);
    expect(
      amounts(INDEXED, { columns: [{ column: 1, role: "ignore", header: "№" }, ...rules.columns!.slice(1)] }),
    ).toEqual(READ);
  });

  it("IMP-10@PoC FR 11: the same table two columns to the right is read like the one in column A", () => {
    const rules: ParseRules = {
      columns: [
        { column: 1, role: "date", header: "Дата" },
        { column: 2, role: "amount", header: "Сума" },
        { column: 3, role: "description", header: "Опис" },
      ],
    };
    const right = [
      ";;Дата;Сума;Опис",
      ";;13.03.2026;-120,50;Кава",
      ";;14.03.2026;-5,00;Хліб",
      ";;15.03.2026;300,00;Зарплата",
    ];
    expect(amounts(right, rules)).toEqual(READ);
  });
});
