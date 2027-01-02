import { describe, expect, it } from "vitest";
import { createTransferProposalSides } from "./index.ts";

/** Security review of #3018: a read of the pairs that was cut short never says «no side of a transfer». */
type Deps = Parameters<typeof createTransferProposalSides>[0];

const sides = (pairs: number) =>
  createTransferProposalSides({
    // Every pair found is a confirmed refund's, so none is a proposal: only the cut itself can hold a row.
    paired: async () => new Set(["refund"]),
    candidates: {
      candidatePairs: async (_householdId: string, { limit }: { limit: number }) =>
        Array.from({ length: Math.min(pairs, limit) }, () => ({
          outflow: { transactionId: "refund" },
          inflow: { transactionId: "other" },
        })),
    },
    rates: async () => [],
  } as unknown as Deps);

describe("BUD-12@PoC: which rows may be a side of a proposed transfer", () => {
  it("BUD-12@PoC AC16: a whole read answers by its pairs; one cut short holds every row asked about", async () => {
    expect(await sides(3).possibleSides("space", ["a", "b"])).toEqual(new Set());
    expect(await sides(30_000).possibleSides("space", ["a", "b"])).toEqual(new Set(["a", "b"]));
  });
});
