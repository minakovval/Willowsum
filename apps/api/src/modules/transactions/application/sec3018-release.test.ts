import { describe, expect, it } from "vitest";
import { Money } from "@willowsum/domain-kernel";
import { releaseFromQueue, type ReleaseDeps } from "./release.ts";
import type { StoredTransaction } from "./stored.ts";

/** Security review of #3018: what was judged before the lock must be what is released under it. */
const ID = "00000000-0000-4000-8000-000000000001";

async function releasedWhenLockedOn(date: string): Promise<readonly string[]> {
  const amount = Money.of("-30.00", "EUR");
  const locked = {
    id: ID,
    amount,
    date,
    status: "posted",
    hidden: false,
    mergedInto: null,
    transfer: null,
    split: null,
    tagIds: [],
    review: "queued",
    version: 1,
  } as unknown as StoredTransaction;
  const deps: ReleaseDeps = {
    read: (_h, run) =>
      run({
        candidates: async () => [{ id: ID, amount, date: "2026-12-20" }],
        expenses: async () =>
          Array.from({ length: 25 }, (_, i) => ({
            id: `sample-${i}`,
            amount: Money.of("-50", "EUR"),
            date: "2026-12-01",
          })),
      }),
    inTx: (_h, run) =>
      run(
        {
          lock: async () => locked,
          update: async (_household: string, next: StoredTransaction) => next,
          enqueueHandOff: async () => undefined,
        } as unknown as Parameters<Parameters<ReleaseDeps["inTx"]>[1]>[0],
        { held: async () => new Set<string>() },
      ),
    today: async () => "2027-01-02",
    convert: async (amounts) => amounts.map(({ amount: value }) => value),
    regularPaid: async () => new Set<string>(),
    possibleSides: async () => new Set<string>(),
    proposedSides: async () => new Set<string>(),
  };
  return (await releaseFromQueue(deps, "space", [ID], async (ids) => new Set(ids))).released;
}

describe("BUD-12@PoC: a row changed between the judgement and the lock", () => {
  it("BUD-12@PoC AC20: another date (another rate) leaves the row for the person", async () => {
    expect(await releasedWhenLockedOn("2026-12-20")).toEqual([ID]);
    expect(await releasedWhenLockedOn("2026-12-19")).toEqual([]);
  });
});
