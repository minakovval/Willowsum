import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { checkDecision, readiness, slotOf, type Decided, type FileReview } from "./review.ts";

/** IMP-05@poc FR 5 (#2487): the person can turn the signs a running total does not confirm. Synthetic file. */
const FILE = "00000000-0000-4000-8000-000000000001";

describe("IMP-05@poc FR 5: the unconfirmed signs have an answer", () => {
  it("IMP-05@poc AC10: a running total — every row is in «потребує перегляду», and flipping the group flips them all", async () => {
    const bytes = readFileSync(
      new URL("../../../../import-corpus/files/ua-own-running-total.csv", import.meta.url),
    );
    const { checks } = await isolatedStatementParser().parse(bytes, {});
    expect(checks.signs.unconfirmed).toHaveLength(12);
    const file = {
      batchFileId: FILE,
      batchId: "00000000-0000-4000-8000-0000000000b1",
      accountId: "00000000-0000-4000-8000-0000000000a1",
      accountCurrency: "UAH",
      suggestedAccountId: null,
      checks,
      history: {
        status: "unknown",
        range: null,
        previousClosing: null,
        newOpening: null,
        difference: null,
        currency: null,
      },
    } as unknown as FileReview;
    const input = { kind: "group", fileId: FILE, group: "review", action: "flip-sign" } as const;
    const flip: Decided = {
      slot: slotOf(input),
      fileId: FILE,
      decision: checkDecision(input, new Map([[FILE, file]]), 0),
      decidedBy: "00000000-0000-4000-8000-0000000000a1",
      decidedAt: new Date("2026-12-24T10:00:00Z"),
    };
    const [plan] = readiness([file], [flip]).files;
    expect(plan!.flipped).toEqual(checks.signs.unconfirmed);
  });
});
