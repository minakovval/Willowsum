import { describe, expect, it } from "vitest";
import {
  computeHistory,
  computeNetWorth,
  computeReport,
  snapshotCalculators,
  type SnapshotSources,
} from "./calculators.ts";

const H = "space-a";
const TODAY = "2026-02-10";

/** Two accounts: cash 100 EUR and a credit card -30 EUR; every balance is the same on every date. */
function sources(calls: string[] = []): SnapshotSources {
  const balance: Record<string, string> = { cash: "100.50", card: "-30.25" };
  return {
    today: async () => TODAY,
    accounts: async () => [
      { ledgerAccountId: "cash", currency: "EUR", group: "cash" },
      { ledgerAccountId: "card", currency: "EUR", group: "credit" },
    ],
    balances: async (_h, id, dates) => {
      calls.push(`balances:${id}:${dates.length}`);
      return dates.map(() => balance[id]!);
    },
    convert: async (_h, amounts) => ({
      currency: "EUR",
      total: amounts.reduce((sum, a) => sum + Number(a.amount), 0).toFixed(2),
      approximate: false,
      unavailableCount: 0,
    }),
  };
}

describe("ARC-10@accounts FR 2: the three calculators of the summary snapshots", () => {
  it("ARC-10@accounts FR 2: net worth on today sums the balances of the accounts counted in it", async () => {
    expect(await computeNetWorth(sources(), H)).toEqual({
      date: TODAY,
      currency: "EUR",
      total: "70.25",
      approximate: false,
      unavailableCount: 0,
    });
  });

  it("ARC-10@accounts FR 2: the history is net worth at the end of each of the last 12 months, read once per account", async () => {
    const calls: string[] = [];
    const value = await computeHistory(sources(calls), H);
    expect(value.points).toHaveLength(12);
    expect(value.points.at(-1)).toMatchObject({ date: TODAY, total: "70.25" });
    expect(calls).toEqual(["balances:cash:12", "balances:card:12"]);
  });

  it("ARC-10@accounts FR 2: the report splits net worth into cash and credit accounts", async () => {
    const value = await computeReport(sources(), H);
    expect(value.total.total).toBe("70.25");
    expect(value.groups.map((g) => [g.group, g.sum.total])).toEqual([
      ["cash", "100.50"],
      ["credit", "-30.25"],
    ]);
  });

  it("ARC-10@accounts FR 2: one calculator answers each snapshot kind", async () => {
    const recompute = snapshotCalculators(sources());
    const signal = new AbortController().signal;
    expect(await recompute({ householdId: H, kind: "net-worth" }, signal)).toHaveProperty("date", TODAY);
    expect(await recompute({ householdId: H, kind: "history" }, signal)).toHaveProperty("points");
    expect(await recompute({ householdId: H, kind: "report" }, signal)).toHaveProperty("groups");
  });
});
