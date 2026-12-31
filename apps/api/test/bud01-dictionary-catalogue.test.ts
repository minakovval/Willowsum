import { describe, expect, it } from "vitest";
import { SYSTEM_TREE } from "../src/modules/categories/domain/catalogue.ts";
import { KEYWORD_CATEGORY_KEYS } from "../src/modules/categorization/domain/dictionary.ts";

describe("BUD-01@poc FR 4: the dictionary of names and the catalogue of categories", () => {
  it("BUD-01@poc FR 4: every key of the names is a category of the catalogue", () => {
    const known = new Set(SYSTEM_TREE.flatMap((g) => g.categories.map((c) => c.key)));
    expect(KEYWORD_CATEGORY_KEYS.filter((key) => !known.has(key))).toEqual([]);
  });
});
