import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { categoryKey, createdCategoryId, createdGroupId } from "./category-ids.ts";
import { categoriesToCreate } from "./created-categories.ts";
import {
  checkDecision,
  DecisionRefused,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";

/**
 * IMP-08@main-flows FR 9, FR 10 (G3 part 3): «Створити категорію» as a decision of the batch and the categories the apply
 * is to make; the ids are derived from the batch, the file and the label. Pure; synthetic checks.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const GROUP = "00000000-0000-4000-8000-0000000000c1";
const AT = new Date("2026-12-12T10:00:00Z");

const file = {
  batchFileId: FILE,
  batchId: BATCH,
  accountId: null,
  accountCurrency: null,
  suggestedAccountId: null,
  checks: { currency: "UAH", flags: [], clarifications: [] } as unknown as StatementChecks,
  recordedAt: AT,
} as unknown as FileReview;

const input = (extra: object = {}): DecisionInput =>
  ({
    kind: "file-category",
    fileId: FILE,
    value: "Кава",
    action: "create",
    groupId: GROUP,
    ...extra,
  }) as DecisionInput;
const check = (d: DecisionInput) => checkDecision(d, new Map([[FILE, file]]), 0);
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

describe("IMP-08@main-flows FR 9: «Створити категорію» is a decision", () => {
  it("IMP-08@main-flows FR 9: the name, the group and the label are tidied; the value stands for a missing name", () => {
    expect(check(input({ value: "  Кава   та чай ", groupId: GROUP.toUpperCase() }))).toEqual({
      kind: "file-category",
      fileId: FILE,
      value: "Кава та чай",
      action: "create",
      name: "Кава та чай",
      groupId: GROUP,
    });
    expect(
      check(
        input({ name: " Кав'ярні ", groupId: undefined, newGroup: { name: " Їжа  поза ", type: "income" } }),
      ),
    ).toMatchObject({
      name: "Кав'ярні",
      newGroup: { name: "Їжа поза", type: "income" },
    });
    expect(check({ kind: "file-category", fileId: FILE, value: "Кава", action: "skip" })).toEqual({
      kind: "file-category",
      fileId: FILE,
      value: "Кава",
      action: "skip",
    });
  });

  it("IMP-08@main-flows FR 9: both groups or none, an empty or too long name are refused", () => {
    const newGroup = { name: "Нова", type: "expense" as const };
    expect(issueOf(input({ newGroup }))).toBe("CATEGORY_INVALID");
    expect(issueOf(input({ groupId: undefined }))).toBe("CATEGORY_INVALID");
    expect(issueOf(input({ name: "   " }))).toBe("CATEGORY_INVALID");
    expect(issueOf(input({ name: "Я".repeat(61) }))).toBe("CATEGORY_INVALID");
    expect(issueOf(input({ groupId: undefined, newGroup: { name: "Я".repeat(61), type: "expense" } }))).toBe(
      "CATEGORY_INVALID",
    );
    expect(issueOf(input())).toBeNull();
  });

  it("IMP-08@main-flows FR 9: the slot is the label's key — the same label in other case or spacing replaces the decision, another label does not", () => {
    expect(slotOf(input({ value: "КАВА " }))).toBe(slotOf(input({ value: "кава" })));
    expect(slotOf(input({ value: "Хліб" }))).not.toBe(slotOf(input()));
    expect(slotOf(input())).toBe(`file-category:${FILE}:${categoryKey("Кава")}`);
  });
});

describe("IMP-08@main-flows FR 10: the categories the apply makes", () => {
  it("IMP-08@main-flows FR 10: only «create» decisions make a category, under derived ids, in the order of the labels' keys", () => {
    const all = decided([
      input({ value: "Кава" }),
      input({ value: "Хліб", groupId: undefined, newGroup: { name: "Пекарні", type: "expense" } }),
      { kind: "file-category", fileId: FILE, value: "Таксі", action: "skip" },
    ]);
    const made = categoriesToCreate([file], all);
    expect(made.map((c) => c.name).sort()).toEqual(["Кава", "Хліб"]);
    expect(made.map((c) => c.key)).toEqual(
      made
        .map((c) => c.key)
        .slice()
        .sort(),
    );
    const coffee = made.find((c) => c.name === "Кава")!;
    expect(coffee).toMatchObject({
      categoryId: createdCategoryId(BATCH, FILE, categoryKey("Кава")),
      group: { kind: "existing", id: GROUP },
    });
    expect(made.find((c) => c.name === "Хліб")!.group).toEqual({
      kind: "new",
      id: createdGroupId(BATCH, "expense", "Пекарні"),
      name: "Пекарні",
      type: "expense",
    });
  });

  it("IMP-08@main-flows FR 10: ids are deterministic name-based UUIDs; another batch, file, label or group type is another id", () => {
    const id = createdCategoryId(BATCH, FILE, categoryKey("Кава"));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(createdCategoryId(BATCH, FILE, categoryKey(" кава"))).toBe(id);
    expect(createdCategoryId(GROUP, FILE, categoryKey("Кава"))).not.toBe(id);
    expect(createdCategoryId(BATCH, GROUP, categoryKey("Кава"))).not.toBe(id);
    expect(createdGroupId(BATCH, "expense", "Їжа")).not.toBe(createdGroupId(BATCH, "income", "Їжа"));
    expect(createdGroupId(BATCH, "expense", "Їжа")).toBe(createdGroupId(BATCH, "expense", " їжа"));
  });
});
