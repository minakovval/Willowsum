import { describe, expect, it } from "vitest";
import { RETURN_THRESHOLD, summarise, type Sample } from "./connection-report.ts";

const sample = (limit: number, rows: [string, string, number][]): Sample => ({
  limit,
  rows: rows.map(([role, state, count]) => ({ role, state, count })),
});

describe("C11 part 2 connection measurement (ADR-0017)", () => {
  it("C11 part 2 measurement: peaks are taken per role and for the stack over the samples, not summed across samples", () => {
    const report = summarise([
      sample(97, [
        ["ws_mod_ledger", "idle", 3],
        ["ws_mod_budget", "active", 2],
        ["other", "idle", 1],
      ]),
      sample(97, [
        ["ws_mod_ledger", "active", 3],
        ["ws_mod_ledger", "idle", 1],
        ["ws_mod_budget", "idle", 1],
      ]),
    ]);
    expect(report).toMatchObject({
      samples: 2,
      limit: 97,
      peakConnections: 6,
      headroom: 91,
      peakByRole: { other: 1, ws_mod_budget: 2, ws_mod_ledger: 4 },
      peakActive: 3,
      overThreshold: false,
    });
  });

  it("C11 part 2 measurement: a peak above 80 % of the limit raises the ADR's trigger, 80 % itself does not", () => {
    expect(RETURN_THRESHOLD).toBe(0.8);
    expect(summarise([sample(100, [["ws_mod_a", "idle", 80]])].flat()).overThreshold).toBe(false);
    expect(summarise([sample(100, [["ws_mod_a", "idle", 81]])]).overThreshold).toBe(true);
  });

  it("C11 part 2 measurement: no samples is an error, not an empty pass", () => {
    expect(() => summarise([])).toThrow("no samples");
  });
});
