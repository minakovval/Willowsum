import { describe, expect, it } from "vitest";
import { computeHistory, type SnapshotSources } from "./calculators.ts";

/** Security review of #2148 (money): each history point converts its balances at its own date's rate. */
describe("Security review #2148: the history's conversion dates", () => {
  it("C11 part 2b: every month-end point is converted with the amounts dated that month-end, in a space of its own", async () => {
    const seen: { householdId: string; dates: string[] }[] = [];
    const sources: SnapshotSources = {
      today: async () => "2026-02-10",
      accounts: async () => [{ ledgerAccountId: "a", currency: "USD", group: "cash" }],
      balances: async (_h, _id, dates) => dates.map(() => "10.00"),
      convert: async (householdId, amounts) => {
        seen.push({ householdId, dates: amounts.map((x) => x.date) });
        return { currency: "EUR", total: "9.00", approximate: false, unavailableCount: 0 };
      },
    };
    const value = await computeHistory(sources, "space-a");
    expect(seen.map((s) => s.householdId)).toEqual(Array(12).fill("space-a"));
    expect(seen.map((s) => s.dates)).toEqual(value.points.map((p) => [p.date]));
    expect(value.points[0]!.date).toBe("2025-03-31");
  });
});
