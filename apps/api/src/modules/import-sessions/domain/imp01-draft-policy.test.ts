import { describe, expect, it } from "vitest";
import {
  BATCH_STATES,
  DRAFT_STATES,
  DRAFT_WARNING_DAYS,
  draftDeletionAt,
  draftWarns,
  isDraftState,
} from "./index.ts";

const DAY = 24 * 60 * 60 * 1000;
const opened = new Date("2026-12-18T09:00:00Z");

describe("IMP-01@main-flows FR 9: the draft's policy", () => {
  it("IMP-01@main-flows FR 9: the draft is an unapplied, not closed batch — never applied, rolled back or cancelled", () => {
    expect(DRAFT_STATES).toEqual(["uploaded", "processing", "parsed", "needs-review", "failed"]);
    for (const s of BATCH_STATES)
      expect(isDraftState(s)).toBe(!["applied", "rolled-back", "cancelled"].includes(s));
  });

  it("IMP-01@main-flows FR 9: the draft is deleted 30 days after it was last opened", () => {
    expect(draftDeletionAt(opened).getTime()).toBe(opened.getTime() + 30 * DAY);
  });

  it("IMP-01@main-flows FR 9, AC 4: the warning is 3 days before the deletion, not earlier (27 days unopened warns)", () => {
    expect(DRAFT_WARNING_DAYS).toBe(3);
    expect(draftWarns(opened, new Date(opened.getTime() + 27 * DAY - 1))).toBe(false);
    expect(draftWarns(opened, new Date(opened.getTime() + 27 * DAY))).toBe(true);
    expect(draftWarns(opened, new Date(opened.getTime() + 29 * DAY))).toBe(true);
  });
});
