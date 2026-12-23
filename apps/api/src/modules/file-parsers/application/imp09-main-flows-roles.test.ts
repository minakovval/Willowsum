import { describe, expect, it } from "vitest";
import { HISTORY_ROLES, type ParseRules } from "../domain/index.ts";
import { readingColumns } from "../domain/reading-report.ts";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-09@main-flows FR 2: every role of the list over a column — category, subcategory, transfer mark, note, tags —
 * is valid in a recipe, and the cells of such a column land in the parsed row. Synthetic rows only.
 */
const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
// Headers say nothing: the roles come from the recipe alone.
const FILE = [
  "A;B;C;D;E;F;G;H",
  "13.03.2026;-120,50;Кава;Їжа;Кафе;;купили вдома;додому",
  "14.03.2026;-5,00;Хліб;Їжа;;так;;",
];
const RULES: ParseRules = {
  columns: [
    { column: 4, role: "category" },
    { column: 5, role: "subcategory" },
    { column: 6, role: "transfer-flag" },
    { column: 7, role: "note" },
    { column: 8, role: "tags" },
  ],
};
const parse = (rules: ParseRules, userColumns?: "ignore") =>
  parseStatement(bytes(FILE), {}, { rules, ...(userColumns ? { userColumns } : {}) });

describe("IMP-09@main-flows FR 2: the roles of the column list in the recipe", () => {
  it("IMP-09@main-flows FR 2: a statement recipe puts each column's cell into the parsed row as printed, empty cell as null", () => {
    const p = parse(RULES);
    expect(p.events.events.map((e) => [e.category, e.subcategory, e.transferMark, e.note, e.tags])).toEqual([
      ["Їжа", "Кафе", null, "купили вдома", "додому"],
      ["Їжа", null, "так", null, null],
    ]);
    // The cells are no part of the description or the figures.
    expect(p.events.events.map((e) => e.description)).toEqual(["Кава", "Хліб"]);
    expect(p.events.events[0]!.legs[0]!.amount).toBe("-120.50");
  });

  it("IMP-09@main-flows FR 2: a column the person gave the role is read also when the file is imported as a statement", () => {
    const p = parse(RULES, "ignore");
    expect(p.events.events[0]).toMatchObject({ category: "Їжа", note: "купили вдома" });
  });

  it("IMP-09@main-flows FR 2: without these roles the rows carry none of them", () => {
    const p = parse({ columns: [{ column: 3, role: "description" }] });
    expect(p.events.events[0]).not.toHaveProperty("note");
  });

  it("IMP-09@main-flows FR 2: a history file read with the role «нотатка» keeps the note; the role is one of the history roles", () => {
    expect(HISTORY_ROLES).toContain("note");
    const lines = ["Дата;Сума;Опис;Х", "13.03.2026;-1,00;Кава;примітка 1", "14.03.2026;-2,00;Хліб;"];
    const h = parseHistory(bytes(lines), {}, { columns: [{ column: 4, role: "note" }] });
    expect(h.rows.map((r) => r.note ?? null)).toEqual(["примітка 1", null]);
  });
});

/** Headers the engine knows: it finds these columns by itself (`userAnalysisColumns`), with no recipe. */
const NAMED = [
  "Date;Amount;Description;Category;Subcategory;Type",
  "13.03.2026;-120,50;Кава;Їжа;Кафе;Витрата",
  "14.03.2026;-500,00;На картку;Їжа;Кафе;Переказ",
];
const named = (columns: ParseRules["columns"] = [], userColumns?: "ignore") =>
  parseStatement(bytes(NAMED), {}, { rules: { columns }, ...(userColumns ? { userColumns } : {}) });
const roleOver = (p: ReturnType<typeof named>, column: number) =>
  readingColumns(p.analysis, (h) => h, p.userCells).find((c) => c.column === column)!.role;

describe("IMP-09@main-flows FR 2: the role over a column is the one whose cells are read", () => {
  it.each([
    ["a found category", 4, "category", "category", "Їжа"],
    ["a found subcategory", 5, "subcategory", "subcategory", "Кафе"],
    ["a found transfer mark", 6, "transfer-flag", "transferMark", "Витрата"],
  ] as const)("IMP-09@main-flows FR 2: %s is read and shown with its role, not «ignore»", (...c) => {
    const [, column, role, field, value] = c;
    const p = named();
    expect(p.events.events[0]![field]).toBe(value);
    expect(roleOver(p, column)).toBe(role);
  });

  it("IMP-09@main-flows FR 2: the person's «ignore» wins over the engine's find: no cell is read", () => {
    const p = named([
      { column: 4, role: "ignore" },
      { column: 5, role: "ignore" },
      { column: 6, role: "ignore" },
    ]);
    for (const e of p.events.events) {
      expect(e.category ?? null).toBeNull();
      expect(e.subcategory ?? null).toBeNull();
      expect(e.transferMark ?? null).toBeNull();
    }
    expect([4, 5, 6].map((c) => roleOver(p, c))).toEqual(["ignore", "ignore", "ignore"]);
  });

  it("IMP-09@main-flows FR 2: another role the person gives wins too: «description» is not also a category", () => {
    const p = named([{ column: 4, role: "description" }]);
    expect(p.events.events[0]!.category ?? null).toBeNull();
    expect(p.events.events[0]!.description).toContain("Їжа");
    expect(roleOver(p, 4)).toBe("description");
  });

  it("IMP-09@main-flows FR 2: imported as a statement the found columns are not read and say «ignore»", () => {
    const p = named([], "ignore");
    expect(p.events.events[0]).not.toHaveProperty("category");
    expect([4, 5, 6].map((c) => roleOver(p, c))).toEqual(["ignore", "ignore", "ignore"]);
  });

  it("IMP-09@main-flows FR 2: a table with one amount column per account reads no category, so none is shown", () => {
    const p = parseStatement(
      bytes([
        "Date;Description;Category;Cash;Card UAH",
        "13.03.2026;Coffee;Food;-120,50;",
        "14.03.2026;Market;Food;;-500,00",
        "15.03.2026;Bread;Food;-30,00;",
      ]),
      {},
      { rules: { columns: [] } },
    );
    expect(p.events.events).toHaveLength(3);
    for (const e of p.events.events) expect(e.category ?? null).toBeNull();
    expect(roleOver(p, 3)).toBe("ignore");
  });
});
