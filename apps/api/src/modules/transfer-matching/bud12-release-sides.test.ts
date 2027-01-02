import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { createTransferProposalSides } from "./index.ts";

/**
 * BUD-12@PoC FR 17, AC16 (#3026): the two answers about transfers the release from «До розбору» asks for — the sides of
 * the proposals (left out of the usual expense) and of every scored pair (rows that stay). Synthetic data.
 */
type Deps = Parameters<typeof createTransferProposalSides>[0];
type Pair = Awaited<ReturnType<Deps["candidates"]["candidatePairs"]>>[number];

const side = (transactionId: string, accountId: string, amount: string) => ({
  transactionId,
  accountId,
  amount: Money.of(amount, "EUR"),
  date: "2026-12-20",
  importBatchId: null,
});
const pair = (out: string, into: string): Pair => ({
  outflow: side(out, "card", "-2.00"),
  inflow: side(into, "saving", "2.00"),
});

/** The store's read: the pairs with one of `ids` on a side, at most `limit`. */
function sides(pairs: readonly Pair[]) {
  const reads: number[] = [];
  const of = createTransferProposalSides({
    candidates: {
      candidatePairs: async (_h: string, { limit, ids }: { limit: number; ids?: readonly string[] }) => {
        const asked = new Set(ids);
        const found = pairs
          .filter((p) => asked.has(p.outflow.transactionId) || asked.has(p.inflow.transactionId))
          .slice(0, limit);
        reads.push(found.length);
        return found;
      },
    },
    rates: async () => [],
  } as unknown as Deps);
  return { of, reads };
}

const ids = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(5, "0")}`);

describe("BUD-12@PoC: the transfers the release asks about", () => {
  it("BUD-12@PoC FR 17: one inflow proposes one expense of many alike, and any of them may be its side", async () => {
    const expenses = ids("out", 40);
    const { of } = sides(expenses.map((out) => pair(out, "in")));
    expect((await of.proposedSides("space", expenses)).size).toBe(1);
    expect(await of.possibleSides("space", expenses)).toEqual(new Set(expenses));
  });

  it("BUD-12@PoC FR 17: more than 20 000 pairs are read in parts, and the proposals are chosen once over all", async () => {
    // 3 000 expenses × 20 inflows = 60 000 pairs: one-to-one over all of them gives 20 proposals, not 20 per part.
    const expenses = ids("out", 3000);
    const inflows = ids("in", 20);
    const { of, reads } = sides(expenses.flatMap((out) => inflows.map((into) => pair(out, into))));
    const proposed = await of.proposedSides("space", [...expenses, "free"]);
    expect(expenses.filter((id) => proposed.has(id))).toHaveLength(20);
    expect(proposed.has("free")).toBe(false);
    expect(Math.max(...reads)).toBeLessThanOrEqual(20_001);
    const possible = await of.possibleSides("space", [...expenses, "free"]);
    expect(possible.size).toBe(3000);
    expect(possible.has("free")).toBe(false);
  });

  it("BUD-12@PoC FR 17: a pair read once for each of its sides is one pair", async () => {
    const { of } = sides([pair("a", "b")]);
    expect(await of.proposedSides("space", ["a", "b"])).toEqual(new Set(["a", "b"]));
  });

  it("BUD-12@PoC AC16: only a row that alone has more pairs than one read takes counts as a side untold", async () => {
    const { of } = sides(ids("in", 25_000).map((into) => pair("busy", into)));
    const proposed = await of.proposedSides("space", ["busy", "quiet"]);
    expect([proposed.has("busy"), proposed.has("quiet")]).toEqual([true, false]);
    expect(await of.possibleSides("space", ["busy", "quiet"])).toEqual(new Set(["busy"]));
  });

  it("BUD-12@PoC AC16: past the most pair rows one answer may read, every row asked about counts as a side", async () => {
    const expenses = ids("out", 600);
    const inflows = ids("in", 1000);
    const { of, reads } = sides(expenses.flatMap((out) => inflows.map((into) => pair(out, into))));
    const asked = [...expenses, "free"];
    expect(await of.possibleSides("space", asked)).toEqual(new Set(asked));
    expect(reads.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(520_001);
  });
});
