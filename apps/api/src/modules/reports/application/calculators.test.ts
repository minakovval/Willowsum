import { describe, expect, it } from "vitest";
import {
  computeHistory,
  computeNetWorth,
  snapshotCalculators,
  valueDate,
  type SnapshotSources,
} from "./calculators.ts";

const H = "space-a";
const TODAY = "2026-02-10";

/** Cash 100.50 EUR and a card owing 30.25 EUR on every date, as module accounts gives them. */
function sources(calls: string[] = []): SnapshotSources {
  return {
    today: async () => TODAY,
    dayEnd: async () => new Date(0),
    holdings: async (_h, dates) => {
      calls.push(`holdings:${dates.length}`);
      return dates.map((date) => ({
        date,
        assets: [{ amount: "100.50", currency: "EUR" }],
        liabilities: [{ amount: "30.25", currency: "EUR" }],
        net: [{ amount: "70.25", currency: "EUR" }],
      }));
    },
    convert: async (_h, amounts) => ({
      currency: "EUR",
      total: amounts.reduce((sum, a) => sum + Number(a.amount), 0).toFixed(2),
      approximate: false,
      unavailableCount: 0,
    }),
  };
}

const sum = (total: string) => ({ currency: "EUR", total, approximate: false, unavailableCount: 0 });

describe("C11 part 2c: the calculators of the summary snapshots", () => {
  it("C11 part 2c: net worth carries its date, assets, debts and whether rates move it", async () => {
    expect(await computeNetWorth(sources(), H)).toEqual({
      date: TODAY,
      ...sum("70.25"),
      assets: sum("100.50"),
      liabilities: sum("30.25"),
      usesRates: false,
    });
  });

  it("C11 part 2c: an amount in another currency than the reporting one marks the value as rate dependent", async () => {
    const foreign: SnapshotSources = {
      ...sources(),
      holdings: async (_h, dates) =>
        dates.map((date) => ({
          date,
          assets: [{ amount: "1.00", currency: "USD" }],
          liabilities: [],
          net: [{ amount: "1.00", currency: "USD" }],
        })),
    };
    expect((await computeNetWorth(foreign, H)).usesRates).toBe(true);
    expect((await computeHistory(foreign, H)).usesRates).toBe(true);
  });

  it("C11 part 2c: the history is 12 month-ends read in one call, today's point last", async () => {
    const calls: string[] = [];
    const value = await computeHistory(sources(calls), H);
    expect(value.points).toHaveLength(12);
    expect(value.points.at(-1)).toMatchObject({ date: TODAY, total: "70.25" });
    expect(value).toMatchObject({ currency: "EUR", usesRates: false });
    expect(calls).toEqual(["holdings:12"]);
  });

  it("C11 part 2c: the date of a stored value is its own date, or the last point of a history", async () => {
    expect(valueDate(await computeNetWorth(sources(), H))).toBe(TODAY);
    expect(valueDate(await computeHistory(sources(), H))).toBe(TODAY);
    expect(valueDate({})).toBeUndefined();
    expect(valueDate(null)).toBeUndefined();
  });

  it("C11 part 2b: one calculator answers each snapshot kind", async () => {
    const recompute = snapshotCalculators(sources());
    const signal = new AbortController().signal;
    expect(await recompute({ householdId: H, kind: "net-worth" }, signal)).toHaveProperty("date", TODAY);
    expect(await recompute({ householdId: H, kind: "history" }, signal)).toHaveProperty("points");
  });
});
