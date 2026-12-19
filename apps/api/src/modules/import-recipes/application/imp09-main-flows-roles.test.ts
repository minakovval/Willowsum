import { describe, expect, it } from "vitest";
import { validateRecipe } from "./index.ts";

/** IMP-09@main-flows FR 2: the roles of the list over a column are valid in a recipe. Synthetic recipes only. */
describe("IMP-09@main-flows FR 2: the person's own roles in a recipe", () => {
  it("IMP-09@main-flows FR 2: category, subcategory, transfer-flag, note and tags are valid column roles of a recipe", () => {
    for (const role of ["category", "subcategory", "transfer-flag", "note", "tags"]) {
      const v = validateRecipe({ schemaVersion: 1, columns: [{ column: 4, role }] });
      expect(v.ok, role).toBe(true);
    }
    const bad = validateRecipe({ schemaVersion: 1, columns: [{ column: 4, role: "colour" }] });
    expect(bad.ok).toBe(false);
  });
});
