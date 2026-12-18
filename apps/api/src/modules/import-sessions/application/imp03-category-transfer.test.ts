import { describe, expect, it } from "vitest";
import { categoryKey } from "./category-ids.ts";
import { withFileCategories, type ApplyPorts, type ApplyRow } from "./apply.ts";
import type { FileCategoryChoices } from "./file-category-choices.ts";

/**
 * IMP-03@main-flows AC3, FIN-03@main-flows AC8: a row of the user's table whose category label the «Категорії» step
 * matched with the space's «Переказ» is marked as a transfer (`tableTransfer`), as a transfer column's mark does.
 * Pure; synthetic data.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const TRANSFER = "00000000-0000-4000-8000-0000000000e1";
const FOOD = "00000000-0000-4000-8000-0000000000e2";
const K_TRANSFER = categoryKey("Переказ");
const K_FOOD = categoryKey("Їжа");
const events = [{ category: "Переказ" }, { category: "Їжа" }];
const none: FileCategoryChoices = { off: new Set(), mapped: new Map(), decided: new Map() };
const tableRow = (key: string, fromTable = true) =>
  ({ row: 2, fileCategoryKey: key, ...(fromTable ? { fromTable: true } : {}) }) as unknown as ApplyRow;
const ports = (
  matches: { kind: "same"; categoryId: string; transfer: boolean }[],
  named: { id: string; transfer: boolean }[] = [],
): Pick<ApplyPorts, "matchCategories"> => ({ matchCategories: async () => ({ matches, named }) });

describe("IMP-03@main-flows AC3, FIN-03@main-flows AC8: a category matched with «Переказ» marks the row", () => {
  it("IMP-03@main-flows AC3, FIN-03@main-flows AC8: a table row whose label the space matches with «Переказ» is marked a transfer; one matched with another category is not", async () => {
    const out = await withFileCategories(
      ports(
        K_TRANSFER < K_FOOD
          ? [
              { kind: "same", categoryId: TRANSFER, transfer: true },
              { kind: "same", categoryId: FOOD, transfer: false },
            ]
          : [
              { kind: "same", categoryId: FOOD, transfer: false },
              { kind: "same", categoryId: TRANSFER, transfer: true },
            ],
      ),
      FILE,
      { rows: [tableRow(K_TRANSFER), tableRow(K_FOOD)] },
      events,
      [],
      none,
    );
    expect(out.rows[0]).toMatchObject({ fileCategoryId: TRANSFER, tableTransfer: true });
    expect(out.rows[1]!.fileCategoryId).toBe(FOOD);
    expect(out.rows[1]!.tableTransfer).toBeUndefined();
  });

  it("IMP-03@main-flows AC3, FIN-03@main-flows AC8: a label the person mapped to «Переказ» marks the row too; a statement row is never marked", async () => {
    const choices: FileCategoryChoices = {
      off: new Set(),
      mapped: new Map([[FILE, new Map([[K_TRANSFER, TRANSFER]])]]),
      decided: new Map([[FILE, new Set([K_TRANSFER])]]),
    };
    const out = await withFileCategories(
      ports([], [{ id: TRANSFER, transfer: true }]),
      FILE,
      { rows: [tableRow(K_TRANSFER), tableRow(K_TRANSFER, false)] },
      events,
      [],
      choices,
    );
    expect(out.rows[0]!.tableTransfer).toBe(true);
    expect(out.rows[1]!.tableTransfer).toBeUndefined();
  });
});
