import { describe, expect, it } from "vitest";
import { AFFECTED_IMPORTS_MAX, affectedImports, affects, type AppliedUse } from "./affected-imports.ts";

// Every name and value is synthetic.
const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-28T10:00:00Z");
const applied = (part: Partial<AppliedUse> = {}): AppliedUse => ({
  batchId: "b1",
  fileId: "f1",
  accountId: "a1",
  formatId: "F",
  formatVersion: 1,
  fields: ["dateOrder", "direction"],
  corrected: [],
  state: "applied",
  applying: false,
  appliedAt: now,
  createdBy: "u1",
  fileName: "invented.csv",
  counts: { new: 3 },
  ...part,
});
const correction = { formatId: "F", fields: ["direction"], version: 2 };
const owner = { userId: "u1", role: "owner", scoped: false };

describe("ENG-09 affected imports", () => {
  it("ENG-09 requirement FR-7: the same format, a confirmed field, an earlier version, still applied", () => {
    expect(affects(applied(), correction)).toBe(true);
    for (const other of [
      applied({ formatId: "G" }),
      applied({ fields: ["dateOrder"] }),
      applied({ formatVersion: 2 }),
      applied({ state: "rolled-back" }),
      applied({ applying: true }),
    ])
      expect(affects(other, correction)).toBe(false);
  });

  it("ENG-09 requirement FR-13: each file once, newest first, bounded", () => {
    const uses = Array.from({ length: AFFECTED_IMPORTS_MAX + 5 }, (_, i) =>
      applied({ fileId: `f${i}`, appliedAt: new Date(now.getTime() - i) }),
    );
    const found = affectedImports([...uses, ...uses], [correction, correction], owner, now);
    expect(found.items.map((i) => i.fileId)).toEqual(
      uses.slice(0, AFFECTED_IMPORTS_MAX).map((u) => u.fileId),
    );
    expect(found.more).toBe(true);
    expect(affectedImports(uses.slice(5), [correction], owner, now).more).toBe(false);
  });

  it("ENG-09 requirement FR-7: cancellable is the rollback's own rule of who and how long", () => {
    const cancellable = (caller: typeof owner, appliedAt = now) =>
      affectedImports([applied({ appliedAt })], [correction], caller, now).items[0]!.cancellable;
    expect(cancellable(owner)).toBe(true);
    expect(cancellable({ userId: "u1", role: "editor", scoped: false })).toBe(true);
    expect(cancellable({ userId: "u2", role: "editor", scoped: false })).toBe(false);
    expect(cancellable({ userId: "u1", role: "viewer", scoped: false })).toBe(false);
    expect(cancellable(owner, new Date(now.getTime() - 31 * DAY))).toBe(false);
  });
});
