import { describe, expect, it } from "vitest";
import { categoryKey } from "./category-ids.ts";
import { fileCategoryKey, fileCategoryLabel } from "./file-categories.ts";

describe("BUD-01@main-flows FR 4 (G6 part 2): the label a table row names", () => {
  it("BUD-01@main-flows FR 4: the subcategory wins over the category; spaces collapse; empty cells name nothing", () => {
    expect(fileCategoryLabel({ category: "Їжа", subcategory: "  Супер   маркети " })).toBe("Супер маркети");
    expect(fileCategoryLabel({ category: " Їжа ", subcategory: "  " })).toBe("Їжа");
    expect(fileCategoryLabel({ category: null, subcategory: null })).toBeNull();
    expect(fileCategoryLabel({})).toBeNull();
    expect(fileCategoryKey({ category: "" })).toBeNull();
  });

  it("BUD-01@main-flows FR 4: the key is the decision slot of the label; a long label is cut to the category name limit", () => {
    expect(fileCategoryKey({ category: "Їжа" })).toBe(categoryKey("Їжа"));
    const long = "а".repeat(90);
    expect(fileCategoryLabel({ category: long })).toHaveLength(60);
    expect(fileCategoryKey({ category: long })).toBe(categoryKey("а".repeat(60)));
  });
});
