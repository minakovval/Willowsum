import { describe, expect, it } from "vitest";
import type { CategoryToCreate } from "./created-categories.ts";
import { withFileCategories, type ApplyPorts, type ApplyRow } from "./apply.ts";
import type { FileCategoryChoices } from "./file-category-choices.ts";

/**
 * BUD-01@main-flows FR 4 (#1724): the category from the file for the rows a restore writes — a category the batch made
 * and the space no longer has leaves the row without one (the restore never refuses). Pure; synthetic data.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const MADE = "00000000-0000-4000-8000-0000000000d1";
const row = { row: 2, fileCategoryKey: "кава" } as unknown as ApplyRow;
const categories = [
  { fileId: FILE, key: "кава", categoryId: MADE, name: "Кава" } as unknown as CategoryToCreate,
];
const choices: FileCategoryChoices = { off: new Set(), mapped: new Map(), decided: new Map() };
const events = [{ category: "Кава" }];
const portOf = (named: string[]): Pick<ApplyPorts, "matchCategories"> => ({
  matchCategories: async () => ({ matches: [], named: named.map((id) => ({ id })) }),
});

describe("BUD-01@main-flows FR 4 (#1724): the restore's category from the file", () => {
  it("BUD-01@main-flows FR 4: a category the batch made that the space still has goes to the row", async () => {
    const out = await withFileCategories(
      portOf([MADE]),
      FILE,
      { rows: [row] },
      events,
      categories,
      choices,
      true,
    );
    expect(out.rows[0]!.fileCategoryId).toBe(MADE);
  });
  it("BUD-01@main-flows FR 4: a category the space no longer has leaves the row without one; no port to check with — none is taken", async () => {
    const gone = await withFileCategories(
      portOf([]),
      FILE,
      { rows: [row] },
      events,
      categories,
      choices,
      true,
    );
    expect(gone.rows[0]!.fileCategoryId).toBeUndefined();
    const blind = await withFileCategories({}, FILE, { rows: [row] }, events, categories, choices, true);
    expect(blind.rows[0]!.fileCategoryId).toBeUndefined();
  });
});
