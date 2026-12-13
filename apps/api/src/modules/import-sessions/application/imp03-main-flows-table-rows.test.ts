import { describe, expect, it } from "vitest";
import { isTableRow } from "./apply.ts";

describe("BUD-12@main-flows FR 1 (G6 part 3): which rows are the user's table rows", () => {
  it("BUD-12@main-flows FR 1: a row with any of the user's own cells — also an empty one — is a table row; a statement row is not", () => {
    expect(isTableRow({ category: "Їжа" })).toBe(true);
    // An empty category cell is still a table row: a table row without a category is not in «До розбору» either.
    expect(isTableRow({ category: null })).toBe(true);
    expect(isTableRow({ subcategory: null })).toBe(true);
    expect(isTableRow({ transferMark: "Так" })).toBe(true);
    expect(isTableRow({})).toBe(false);
  });
});
