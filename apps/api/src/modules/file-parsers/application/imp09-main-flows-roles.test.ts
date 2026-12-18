import { describe, expect, it } from "vitest";
import { validateRecipe } from "../../import-recipes/index.ts";
import { HISTORY_ROLES, type ParseRules } from "../domain/index.ts";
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
  it("IMP-09@main-flows FR 2: category, subcategory, transfer-flag, note and tags are valid column roles of a recipe", () => {
    for (const role of ["category", "subcategory", "transfer-flag", "note", "tags"]) {
      const v = validateRecipe({ schemaVersion: 1, columns: [{ column: 4, role }] });
      expect(v.ok, role).toBe(true);
    }
    const bad = validateRecipe({ schemaVersion: 1, columns: [{ column: 4, role: "colour" }] });
    expect(bad.ok).toBe(false);
  });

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
