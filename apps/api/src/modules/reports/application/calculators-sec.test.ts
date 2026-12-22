import { describe, expect, it } from "vitest";
import { computeHistory, type SnapshotSources } from "./calculators.ts";

/**
 * Security review of #2148 (money): each past history point converts its amounts at its own date's rate; today's point
 * takes the latest rate (date null), as the live summary does.
 */
describe("Security review #2148: the history's conversion dates", () => {
  it("C11 part 2b: every month-end point is converted with the amounts dated that month-end, in a space of its own", async () => {
    const seen: { householdId: string; dates: (string | null)[] }[] = [];
    const sources: SnapshotSources = {
      today: async () => "2026-02-10",
      dayEnd: async () => new Date(0),
      holdings: async (_h, dates) =>
        dates.map((date) => ({
          date,
          assets: [{ amount: "10.00", currency: "USD" }],
          liabilities: [],
          net: [{ amount: "10.00", currency: "USD" }],
        })),
      convert: async (householdId, amounts) => {
        seen.push({ householdId, dates: amounts.map((x) => x.date) });
        return { currency: "EUR", total: "9.00", approximate: false, unavailableCount: 0 };
      },
    };
    const value = await computeHistory(sources, "space-a");
    // Each point converts three sums: net, assets and debts (the debts here are empty).
    expect(seen.map((s) => s.householdId)).toEqual(Array(36).fill("space-a"));
    expect(seen.map((s) => s.dates).filter((d) => d.length > 0)).toEqual(
      value.points.flatMap((p) => {
        const date = p.date === "2026-02-10" ? null : p.date;
        return [[date], [date]];
      }),
    );
    expect(value.points[0]!.date).toBe("2025-03-31");
  });
});
