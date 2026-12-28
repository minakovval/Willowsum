// ENG-07@engine FR 9: when the rows of a new reading are looked at. Invented readings, codes only.
import { describe, expect, it } from "vitest";

import { engineChecksOf } from "./review-rule.ts";
import type { EngineReading } from "./types.ts";

interface Given {
  readonly status?: string;
  readonly reason?: string;
  readonly open?: readonly boolean[];
  readonly marks?: readonly string[];
  readonly line?: { readonly class: string; readonly marks: readonly string[] };
  readonly review?: boolean;
  readonly unplaced?: readonly number[];
}

const reading = (given: Given): EngineReading =>
  ({
    open: (given.open ?? []).map((blocks) => ({ field: "number", table: 1, blocks })),
    tables: [{ operations: [{ record: 1, row: 2, marks: given.marks ?? [] }] }],
    report: given.line ? [{ record: 2, row: 3, ...given.line }] : [],
    unplaced: given.unplaced ?? [],
    review: given.review ?? false,
    status: {
      status: given.status ?? "verified",
      groups: [{ status: given.status ?? "verified", reason: given.reason ?? "covered", review: [] }],
    },
  }) as unknown as EngineReading;

describe("ENG-07@engine FR 9: the review rule", () => {
  it.each<[string, Given, boolean, string | null]>([
    ["verified, nothing marked", {}, false, null],
    ["verified, only a field that does not block", { open: [false] }, false, null],
    ["verified, a row «В обробці»", { line: { class: "operation", marks: ["pending"] } }, false, null],
    ["unproven, nothing asked", { status: "unverified", reason: "not-covered" }, false, "not-covered"],
    ["unproven, the questions answered", { status: "unverified" }, true, null],
    ["verified with a marked operation", { marks: ["no-amount"] }, false, "marks"],
    [
      "answered with a marked line",
      { status: "unverified", line: { class: "operation", marks: ["fee-unchecked"] } },
      true,
      "marks",
    ],
    ["a row not recognised", { line: { class: "unrecognised", marks: [] } }, false, "unrecognised"],
    ["money outside every reading", { unplaced: [4] }, false, "unrecognised"],
    ["the reading asks for it", { review: true }, false, "marks"],
    ["a mismatch, though answered", { status: "mismatch" }, true, "check-failed"],
    [
      "answered, a blocking field still open",
      { status: "unverified", reason: "amount-unknown", open: [true] },
      true,
      "amount-unknown",
    ],
  ])("ENG-07@engine FR 9: %s", (_name, given, answered, reason) => {
    expect(engineChecksOf(reading(given), answered).review?.reason ?? null).toBe(reason);
  });

  it("ENG-07@engine FR 9: blocking fields by name, the others counted, row numbers of the marked rows", () => {
    const made = engineChecksOf(
      reading({
        open: [true, false, false],
        marks: ["no-amount"],
        line: { class: "unrecognised", marks: [] },
      }),
      false,
    );
    expect(made.open).toEqual([{ field: "number", table: 1 }]);
    expect(made.systemAnswered).toBe(2);
    expect(made.review!.rows).toEqual([2, 3]);
  });
});
