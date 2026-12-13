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

  it("BUD-01@main-flows FR 4: a label with characters outside the BMP is cut as the decision cuts it and stays within the category name limit", () => {
    // review.ts cuts a decision's value and checks a category name in UTF-16 units (CATEGORY_NAME_MAX); the row's label
    // must be cut the same way, or the decision's slot never matches its rows and the created name is refused.
    const cell = "Їжа 🍔".repeat(12); // 72 UTF-16 units, 60 code points
    expect(fileCategoryLabel({ category: cell })!.length).toBeLessThanOrEqual(60);
    expect(fileCategoryKey({ category: cell })).toBe(categoryKey(cell.slice(0, 60)));
  });
});
