import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { categoryKey, cutLabel } from "./category-ids.ts";
import { categoriesToCreate } from "./created-categories.ts";
import { fileCategoryLabel } from "./file-categories.ts";
import { fileCategoryChoices } from "./file-category-choices.ts";
import { composeFileCategories, type CategoryAnswer, type FileCategoryRead } from "./file-category-list.ts";
import {
  checkDecision,
  DecisionRefused,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";

/**
 * IMP-08@main-flows FR 9, FR 10, FR 11 (G15 part 1): the list of a file's categories, the decisions «зіставити з наявною»
 * and «Імпортувати без категорій», the one cut of a label. Pure; synthetic data.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const GROUP = "00000000-0000-4000-8000-0000000000c1";
const CAT = "00000000-0000-4000-8000-0000000000d1";
const AT = new Date("2026-12-13T10:00:00Z");

const file = {
  batchFileId: FILE,
  batchId: BATCH,
  accountId: null,
  accountCurrency: null,
  suggestedAccountId: null,
  checks: { currency: "UAH", flags: [], clarifications: [] } as unknown as StatementChecks,
  recordedAt: AT,
} as unknown as FileReview;
const files = new Map([[FILE, file]]);
const check = (d: DecisionInput) => checkDecision(d, files, 0);
const issueOf = (d: DecisionInput) => {
  try {
    check(d);
  } catch (e) {
    if (e instanceof DecisionRefused) return e.issue;
    throw e;
  }
  return null;
};
const decided = (inputs: readonly DecisionInput[]): Decided[] =>
  inputs.map((d) => ({ slot: slotOf(d), fileId: FILE, decision: check(d), decidedBy: GROUP, decidedAt: AT }));
const map = (value: string, extra: object = {}): DecisionInput =>
  ({ kind: "file-category", fileId: FILE, value, action: "map", categoryId: CAT, ...extra }) as DecisionInput;
const create = (value: string, extra: object = {}): DecisionInput =>
  ({
    kind: "file-category",
    fileId: FILE,
    value,
    action: "create",
    groupId: GROUP,
    ...extra,
  }) as DecisionInput;

describe("IMP-08@main-flows FR 9 (G15 part 1): «зіставити з наявною» is a decision", () => {
  it("IMP-08@main-flows FR 9: a label mapped to a category of the space is stored with the category's id in lower case, in the slot of the label", () => {
    expect(check(map("  Їжа  ", { categoryId: CAT.toUpperCase() }))).toEqual({
      kind: "file-category",
      fileId: FILE,
      value: "Їжа",
      action: "map",
      categoryId: CAT,
    });
    expect(slotOf(map("їжа"))).toBe(`file-category:${FILE}:${categoryKey("Їжа")}`);
    // The same slot as «Створити»: the later decision of the label replaces the earlier one.
    expect(slotOf(create("Їжа"))).toBe(slotOf(map("Їжа")));
  });

  it("IMP-08@main-flows FR 9: a map without a category, or with a group or a name, and a create with a category are refused", () => {
    expect(issueOf(map("Їжа", { categoryId: undefined }))).toBe("CATEGORY_INVALID");
    expect(issueOf(map("Їжа", { groupId: GROUP }))).toBe("CATEGORY_INVALID");
    expect(issueOf(map("Їжа", { name: "Інша" }))).toBe("CATEGORY_INVALID");
    expect(issueOf(create("Їжа", { categoryId: CAT }))).toBe("CATEGORY_INVALID");
    expect(issueOf(map("   "))).toBe("CATEGORY_INVALID");
  });

  it("IMP-08@main-flows FR 9: «Імпортувати без категорій» is one decision of the file, in a slot of its own; a decision of another file is refused", () => {
    const d = { kind: "file-categories", fileId: FILE, mode: "none" } as DecisionInput;
    expect(check(d)).toEqual({ kind: "file-categories", fileId: FILE, mode: "none" });
    expect(slotOf(d)).toBe(`file-categories:${FILE}`);
    expect(slotOf({ ...d, mode: "carry" } as DecisionInput)).toBe(slotOf(d));
    expect(issueOf({ ...d, fileId: "00000000-0000-4000-8000-0000000000ff" } as DecisionInput)).toBe(
      "UNKNOWN_FILE",
    );
  });

  it("IMP-08@main-flows FR 9, AC38: with «без категорій» nothing is made and nothing is mapped for the file", () => {
    const all = decided([
      create("Нова"),
      map("Стара"),
      { kind: "file-categories", fileId: FILE, mode: "none" } as DecisionInput,
    ]);
    expect(categoriesToCreate([file], all)).toEqual([]);
    expect(categoriesToCreate([file], all.slice(0, 2))).toHaveLength(1);
    const choices = fileCategoryChoices([file], all);
    expect([...choices.off]).toEqual([FILE]);
    expect(choices.mapped.get(FILE)?.get(categoryKey("Стара"))).toBe(CAT);
    expect([...(choices.decided.get(FILE) ?? [])].sort()).toEqual(
      [categoryKey("Нова"), categoryKey("Стара")].sort(),
    );
    // Back to «carry»: the same slot, no longer off.
    const back = decided([
      create("Нова"),
      { kind: "file-categories", fileId: FILE, mode: "carry" } as DecisionInput,
    ]);
    expect(categoriesToCreate([file], back)).toHaveLength(1);
    expect(fileCategoryChoices([file], back).off.size).toBe(0);
  });
});

describe("IMP-08@main-flows FR 9 (G15 part 1, #1718 finding): one cut of a label", () => {
  it("IMP-08@main-flows FR 9: the label of the list, the decision's value and its slot agree for a label cut at an emoji, and no lone surrogate is left", () => {
    const cell = `${"Д".repeat(59)}😀 хвіст`;
    const label = fileCategoryLabel({ category: cell })!;
    expect(label).toBe("Д".repeat(59));
    expect(label).toBe(cutLabel(cell));
    const stored = check({
      kind: "file-category",
      fileId: FILE,
      value: label,
      action: "skip",
    } as DecisionInput);
    expect((stored as { value: string }).value).toBe(label);
    // The raw cell as a decision's value has the same slot (it is cut by the same function).
    const raw = { kind: "file-category", fileId: FILE, value: cell, action: "skip" } as DecisionInput;
    expect(slotOf(raw)).toBe(slotOf({ ...raw, value: label } as DecisionInput));
    expect(/[\uD800-\uDFFF]/.test(label.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""))).toBe(false);
  });
});

const read = (
  labels: [string, number][],
  decisions: Decided[] = [],
  transactions = 100,
): FileCategoryRead => ({
  version: 3,
  transactions,
  applicable: true,
  labels: labels.map(([label, count]) => ({ key: categoryKey(label), label, count })),
  decisions,
});
const found = (name: string, extra: object = {}) => ({
  categoryId: CAT,
  name,
  groupName: "Група",
  transfer: false,
  ...extra,
});
const answer = (
  matches: Record<string, ReturnType<typeof found> & { kind: "same" | "similar" }>,
  named: CategoryAnswer["named"] = [],
): CategoryAnswer => ({
  matches: Object.entries(matches).map(([label, m]) => ({ label, ...m })),
  named,
  spaceCategories: 40,
});

describe("IMP-08@main-flows FR 9, FR 11, AC35, AC37, AC39, AC40 (G15 part 1): the list", () => {
  it("IMP-08@main-flows AC39: the labels with the name of a category of the space are listed once as unchanged and are not in the table", () => {
    const list = composeFileCategories(
      read([
        ["Продукти", 900],
        ["Кава", 50],
        ["Рідкісна", 5],
      ]),
      answer({
        Продукти: { ...found("Продукти"), kind: "same" },
        Кава: { ...found("Кава"), kind: "similar" },
      }),
    );
    expect(list.unchanged.map((u) => [u.label, u.count])).toEqual([["Продукти", 900]]);
    expect(list.items.map((i) => [i.label, i.status, i.suggestion.action])).toEqual([
      ["Кава", "similar", "map"],
      ["Рідкісна", "none", "create"],
    ]);
  });

  it("IMP-08@main-flows AC37: the summary says how many rows carry the file's category, how many have none, and what happens to the categories", () => {
    const list = composeFileCategories(
      read(
        [
          ["Продукти", 2000],
          ["Кава", 700],
          ["Нова", 27],
        ],
        [],
        2840,
      ),
      answer({
        Продукти: { ...found("Продукти"), kind: "same" },
        Кава: { ...found("Кава"), kind: "similar" },
      }),
    );
    expect(list.summary).toEqual({
      transactions: 2840,
      withCategory: 2727,
      carried: 2727,
      withoutCategory: 113,
      fileCategories: 3,
      spaceCategories: 40,
      existing: 2,
      newCategories: 1,
      newGroups: 0,
      transfers: 0,
    });
  });

  it("IMP-08@main-flows AC40: a label that is a transfer is suggested as the category of transfers, marked, and its rows are counted", () => {
    const list = composeFileCategories(
      read([
        ["Переказ", 214],
        ["Нова", 3],
      ]),
      answer({ Переказ: { ...found("Переказ", { transfer: true }), kind: "same" } }),
    );
    expect(list.unchanged).toEqual([]);
    expect(list.items[0]).toMatchObject({ label: "Переказ", transfer: true, suggestion: { action: "map" } });
    expect(list.summary.transfers).toBe(214);
  });

  it("IMP-08@main-flows FR 9: a decision is shown as made — map to a named category, create with the new group, skip — and a skipped label's rows are not carried; the same input always gives the same list", () => {
    const decisions = decided([
      map("Кава"),
      create("Нова", { groupId: undefined, newGroup: { name: "Моя Група", type: "expense" } }),
      { kind: "file-category", fileId: FILE, value: "Пропуск", action: "skip" } as DecisionInput,
    ]);
    const ask = read(
      [
        ["Кава", 10],
        ["Нова", 5],
        ["Пропуск", 4],
      ],
      decisions,
      30,
    );
    const named = [{ id: CAT, name: "Кава та чай", groupName: "Їжа", transfer: false }];
    const first = composeFileCategories(ask, answer({}, named));
    expect(first.items.map((i) => [i.label, i.decision?.action])).toEqual([
      ["Кава", "map"],
      ["Нова", "create"],
      ["Пропуск", "skip"],
    ]);
    expect(first.items[0]!.decision).toMatchObject({ category: { name: "Кава та чай" } });
    expect(first.summary).toMatchObject({
      carried: 15,
      withoutCategory: 15,
      existing: 1,
      newCategories: 1,
      newGroups: 1,
    });
    expect(composeFileCategories(ask, answer({}, named))).toEqual(first);
  });

  it("IMP-08@main-flows FR 9: a name made twice in the file, or the name of a category of the space, is a duplicate; the rename is the name", () => {
    const decisions = decided([
      create("А", { name: "Спільна" }),
      create("Б", { name: "СПІЛЬНА" }),
      create("В", { name: "Продукти" }),
    ]);
    const list = composeFileCategories(
      read(
        [
          ["А", 3],
          ["Б", 2],
          ["В", 1],
        ],
        decisions,
      ),
      answer({ Продукти: { ...found("Продукти"), kind: "same" } }),
    );
    expect(Object.fromEntries(list.items.map((i) => [i.label, i.duplicate]))).toEqual({
      А: "file",
      Б: "file",
      В: "existing",
    });
  });

  it("IMP-08@main-flows FR 9: with «без категорій» the summary has no carried rows, no new categories and no new groups; the table is kept to go back", () => {
    const decisions = decided([
      create("Нова", { groupId: undefined, newGroup: { name: "Г", type: "expense" } }),
      { kind: "file-categories", fileId: FILE, mode: "none" } as DecisionInput,
    ]);
    const list = composeFileCategories(read([["Нова", 5]], decisions, 8), answer({}));
    expect(list.mode).toBe("none");
    expect(list.summary).toMatchObject({
      carried: 0,
      withoutCategory: 8,
      newCategories: 0,
      newGroups: 0,
      existing: 0,
    });
    expect(list.items).toHaveLength(1);
  });
});
