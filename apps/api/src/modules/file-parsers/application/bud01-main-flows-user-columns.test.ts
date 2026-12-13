import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * BUD-01@main-flows FR 4, IMP-08@main-flows FR 9 (G6 part 2): the user's own category, subcategory and transfer-mark
 * columns of a table are read into the statement's events; imported as a statement they are not. Synthetic labels only.
 */
const csv = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\r\n") + "\r\n");

const TABLE = csv([
  "Дата;Сума;Опис;Категорія;Підкатегорія;Тип",
  "01.03.2026;-120,50;SILPO 1234 KYIV;Їжа;Супермаркети;витрата",
  "02.03.2026;-45,00;Кав'ярня «Вигадка»;Кав'ярні;;витрата",
  "03.03.2026;-1 000,00;На свою картку;;;переказ",
]);

describe("BUD-01@main-flows FR 4: the user's columns are read into the events", () => {
  it("BUD-01@main-flows FR 4: each row carries its category, subcategory and transfer mark as printed, null for an empty cell", () => {
    const events = parseStatement(TABLE).events.events;
    expect(events.map((e) => [e.category, e.subcategory, e.transferMark])).toEqual([
      ["Їжа", "Супермаркети", "витрата"],
      ["Кав'ярні", null, "витрата"],
      [null, null, "переказ"],
    ]);
    // The cells of the category and the subcategory are no part of the text of the row.
    expect(events.map((e) => e.description).join("|")).not.toMatch(/Їжа|Супермаркети|Кав'ярні/u);
  });

  it("BUD-01@main-flows FR 4: a file without such columns has no such fields, and a file imported as a statement does not read them", () => {
    const plain = parseStatement(csv(["Дата;Сума;Опис", "01.03.2026;-120,50;SILPO 1234 KYIV"]));
    expect(Object.keys(plain.events.events[0]!)).not.toContain("category");
    const asStatement = parseStatement(TABLE, {}, { userColumns: "ignore" }).events.events;
    expect(asStatement.every((e) => !("category" in e) && !("transferMark" in e))).toBe(true);
  });
});
