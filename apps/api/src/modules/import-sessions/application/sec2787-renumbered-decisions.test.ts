// ENG-05@engine FR 10 (security review of #2787): a workbook of several sheets read before its rows were numbered as the
// «original» view shows them has other numbers; a decision about a row never moves to another operation.
import { describe, expect, it } from "vitest";

import type { StatementEvent } from "../../file-parsers/index.ts";
import { maskedEngine } from "./engine-checks.ts";
import { carryReread } from "./reread-decisions.ts";
import { slotOf, type Decided, type DecisionInput, type FileReview } from "./review.ts";

const FILE = "00000000-0000-4000-8000-000000000003";
const ACCOUNT = "00000000-0000-4000-8000-000000000011";

const review = (numbering?: string) =>
  ({
    batchFileId: FILE,
    accountId: ACCOUNT,
    accountCurrency: "EUR",
    checks: {
      bounds: { closing: null, currency: "EUR" },
      flags: [],
      clarifications: [],
      signs: { rows: [], unconfirmed: [], card: null },
      account: { status: "match" },
      engine: maskedEngine({ open: [], systemAnswered: 0, review: null, ...(numbering && { numbering }) }),
    },
  }) as unknown as FileReview;

const EVENTS = [5, 6, 7].map((row) => ({
  row,
  date: "2026-05-13",
  legs: [{ amount: "-1.00", currency: "EUR" }],
})) as unknown as StatementEvent[];

const decided = (decision: DecisionInput): Decided => ({
  slot: slotOf(decision),
  fileId: FILE,
  decision: decision as Decided["decision"],
  decidedBy: "member",
  decidedAt: new Date("2026-07-01T10:00:00Z"),
});
const LEFT_OUT = decided({ kind: "row", fileId: FILE, row: 6, action: "exclude" });
const CATEGORIES = decided({ kind: "file-categories", fileId: FILE, mode: "carry" });

const kinds = (before: FileReview, after: FileReview) => {
  const { carried, lost } = carryReread(before, after, [before], [LEFT_OUT, CATEGORIES], EVENTS, new Set());
  return [carried, lost].map((list) => list.map((d) => d.decision.kind));
};

describe("ENG-05@engine FR 10: decisions about rows and the numbering of the rows", () => {
  it.each([
    ["a draft of the earlier numbering loses its row decisions, the rest stays", undefined, "sheets"],
    ["and so does one read back by the earlier version", "sheets", undefined],
    ["an unknown mark is no mark", "other", "sheets"],
  ])("ENG-05@engine FR 10: %s", (_name, before, after) => {
    expect(kinds(review(before), review(after))).toEqual([["file-categories"], ["row"]]);
  });

  it.each([["sheets"], [undefined]])(
    "ENG-05@engine FR 10: with one numbering (%s) a row left out stays left out",
    (numbering) => {
      expect(kinds(review(numbering), review(numbering))[1]).toEqual([]);
    },
  );
});
