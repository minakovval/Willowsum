import { describe, expect, it } from "vitest";
import {
  buildStepRow,
  diffStepRow,
  finishActionStep,
  finishBlocked,
  reconcileDecisions,
} from "./wizardSteps.ts";

describe("CMP-14@main-flows: return to an earlier step (decisions follow the subject)", () => {
  const previous = new Map<string, string>(
    Array.from({ length: 40 }, (_, i) => [`cat-${i}`, `mapped-${i}`] as const),
  );
  const makeDefault = (key: string) => `default-${key}`;

  it("CMP-14@main-flows AC1: removing a file with 3 of 40 categories keeps 37 mappings, drops 3 and leaves no «!»", () => {
    const subjects = Array.from({ length: 37 }, (_, i) => `cat-${i}`);
    const result = reconcileDecisions(previous, subjects, makeDefault);
    expect(result.decisions.size).toBe(37);
    expect(result.decisions.get("cat-5")).toBe("mapped-5");
    expect(result.dropped).toEqual(["cat-37", "cat-38", "cat-39"]);
    expect(result.added).toEqual([]);
    expect(result.hasNew).toBe(false);
  });

  it("CMP-14@main-flows AC2: adding a file with 2 new categories keeps 40, gives 2 the default and marks the step", () => {
    const subjects = [...previous.keys(), "cat-new-a", "cat-new-b"];
    const result = reconcileDecisions(previous, subjects, makeDefault);
    expect(result.decisions.size).toBe(42);
    expect(result.decisions.get("cat-0")).toBe("mapped-0");
    expect(result.decisions.get("cat-new-a")).toBe("default-cat-new-a");
    expect(result.added).toEqual(["cat-new-a", "cat-new-b"]);
    expect(result.hasNew).toBe(true);
    expect(result.dropped).toEqual([]);
  });

  it("CMP-14@main-flows «Повернення на ранній крок» і «Поведінка»: the decisions are bound to the subject, not to its position", () => {
    const reversed = [...previous.keys()].reverse();
    const result = reconcileDecisions(previous, reversed, makeDefault);
    expect(result.decisions.get("cat-0")).toBe("mapped-0");
    expect(result.decisions.get("cat-39")).toBe("mapped-39");
  });

  it("CMP-14@main-flows AC2: the finishing action is blocked while a step with new subjects is not opened", () => {
    expect(finishBlocked([{ hasNew: false }, { hasNew: true }])).toBe(true);
    expect(finishBlocked([{ hasNew: false }, { hasNew: false }])).toBe(false);
    expect(finishBlocked([])).toBe(false);
  });
});

describe("CMP-14@main-flows: a step that may be absent", () => {
  const steps = [
    { id: "files", exists: true },
    { id: "categories", exists: false },
    { id: "review", exists: true },
    { id: "accounts", exists: true },
  ];

  it("CMP-14@main-flows AC3: a bank statement without a category column keeps the categories step in the row as not needed; review is passed and the finishing action is on accounts", () => {
    const row = buildStepRow(steps);
    expect(row.map((s) => s.id)).toEqual(["files", "categories", "review", "accounts"]);
    expect(row.map((s) => s.skipped)).toEqual([false, true, false, false]);
    expect(
      finishActionStep([
        { id: "review", skipped: true },
        { id: "accounts", skipped: false },
      ]),
    ).toBe("accounts");
  });

  it("CMP-14@main-flows AC4: a table with a category column keeps the categories step in the row", () => {
    const row = buildStepRow(steps.map((s) => ({ ...s, exists: true })));
    expect(row.map((s) => s.id)).toEqual(["files", "categories", "review", "accounts"]);
  });

  it("CMP-14@main-flows «Крок, якого може не бути»: the finishing action is on the last step that is not skipped; with no review and no categories it is accounts", () => {
    expect(
      finishActionStep([
        { id: "categories", skipped: false },
        { id: "review", skipped: true },
        { id: "accounts", skipped: false },
      ]),
    ).toBe("accounts");
    expect(
      finishActionStep([
        { id: "categories", skipped: false },
        { id: "review", skipped: false },
        { id: "accounts", skipped: true },
      ]),
    ).toBe("review");
    expect(finishActionStep([{ id: "review", skipped: true }])).toBeNull();
  });

  it("CMP-14@main-flows «Крок, якого може не бути»: a changed answer on the first step shows the step or hides it and the row is reported as changed", () => {
    expect(diffStepRow(["files", "review"], ["files", "categories", "review"])).toEqual({
      added: ["categories"],
      removed: [],
      changed: true,
    });
    expect(diffStepRow(["files", "categories"], ["files"])).toEqual({
      added: [],
      removed: ["categories"],
      changed: true,
    });
    expect(diffStepRow(["files"], ["files"]).changed).toBe(false);
  });
});
