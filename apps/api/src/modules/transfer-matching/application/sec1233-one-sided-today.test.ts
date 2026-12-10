import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it, vi } from "vitest";
import { flagOneSidedTransfers, type OneSidedDeps } from "./one-sided.ts";

/** sec1233 (ARC-03@PoC FR 7, #1103): the date comes from the run's own space, once, and a failed read stops the run. */
const SPACE = "11111111-1111-4111-8111-111111111111";
const SINGLE = {
  transactionId: "t1",
  accountId: "a1",
  amount: Money.of("-300.00", "EUR"),
  date: "2026-10-17",
  counterparty: null,
  description: "Переказ на власний рахунок",
};

function setup(today: OneSidedDeps["today"]) {
  const flag = vi.fn(async (_h: string, _a: string, items: readonly unknown[]) => items.length);
  const singles = vi.fn(async () => [SINGLE]);
  const oneSided: OneSidedDeps = {
    singles,
    oneSided: async () => ({ items: [], count: 0 }),
    confirmed: async () => ({ items: [], count: 0 }),
    cards: async () => new Set<string>(),
    flag,
    today,
  };
  const deps = { candidates: { candidatePairs: async () => [] }, rates: async () => [] };
  return { flag, singles, run: () => flagOneSidedTransfers(deps, oneSided, SPACE, "u") };
}

describe("sec1233: today(space) of the one-sided check", () => {
  it("asks for the date of the run's own space, once per run", async () => {
    const today = vi.fn<OneSidedDeps["today"]>(async () => "2026-10-21");
    await setup(today).run();
    expect(today).toHaveBeenCalledTimes(1);
    expect(today).toHaveBeenCalledWith(SPACE);
  });

  it("a failed read of the space's date rejects the run and flags nothing (no fallback date)", async () => {
    const t = setup(async () => {
      throw new Error("today(space): no such space");
    });
    await expect(t.run()).rejects.toThrow("no such space");
    expect(t.flag).not.toHaveBeenCalled();
  });
});
