import { afterEach, describe, expect, it } from "vitest";
import { daysApart, pairLimitIssues, PAIR_MAX_DAYS, type LimitedSide } from "./transfers.ts";

/**
 * IMP-03@PoC v2 FR 24 (wave 6 row 9): what a pair made by hand may not be, without I/O — two sides more than 30 days
 * apart (owner 2026-11-02) or a side marked «Це переказ». A transaction's date is a calendar day of the space, so the
 * count does not depend on the process's zone or a clock change.
 */
const side = (date: string, oneSided: LimitedSide["oneSided"] = null): LimitedSide => ({ date, oneSided });
const zone = process.env.TZ;

afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe("IMP-03@PoC v2 FR 24: the limits of a pair made by hand", () => {
  it("IMP-03@PoC v2 AC19: 1 October and 26 October (25 days) — no issue, whichever side is first", () => {
    expect(daysApart("2026-10-01", "2026-10-26")).toBe(25);
    expect(pairLimitIssues(side("2026-10-01"), side("2026-10-26"))).toEqual([]);
    expect(pairLimitIssues(side("2026-10-26"), side("2026-10-01"))).toEqual([]);
  });

  it("IMP-03@PoC v2 AC23: 1 September and 15 October (44 days) — `too_far_apart` on the other side", () => {
    expect(daysApart("2026-09-01", "2026-10-15")).toBe(44);
    expect(pairLimitIssues(side("2026-09-01"), side("2026-10-15"))).toEqual([
      { field: "counterpartId", issue: "too_far_apart" },
    ]);
  });

  it("IMP-03@PoC v2 AC23 boundary: exactly 30 days is a pair, 31 is not — across a clock change and in any zone of the process", () => {
    expect(PAIR_MAX_DAYS).toBe(30);
    // 15 March → 14 April crosses the European and the American clock change; 28 Feb → 30 March a short month.
    for (const tz of [
      "UTC",
      "Europe/Kyiv",
      "America/Los_Angeles",
      "Pacific/Kiritimati",
      "Pacific/Pago_Pago",
    ]) {
      process.env.TZ = tz;
      expect(pairLimitIssues(side("2026-03-15"), side("2026-04-14")), tz).toEqual([]);
      expect(pairLimitIssues(side("2026-03-15"), side("2026-04-15")), tz).toEqual([
        { field: "counterpartId", issue: "too_far_apart" },
      ]);
      expect(pairLimitIssues(side("2026-03-30"), side("2026-02-28")), tz).toEqual([]);
      expect(pairLimitIssues(side("2026-03-31"), side("2026-02-28")), tz).toEqual([
        { field: "counterpartId", issue: "too_far_apart" },
      ]);
      // Over a year's end.
      expect(pairLimitIssues(side("2026-12-15"), side("2027-01-14")), tz).toEqual([]);
      expect(pairLimitIssues(side("2026-12-15"), side("2027-01-15")), tz).toHaveLength(1);
    }
  });

  it("IMP-03@PoC v2 AC24: a side marked «Це переказ» is no free transaction — `one_sided_transfer` on that side; a flag of the system or «Це не переказ» is", () => {
    const marked = { state: "marked" };
    expect(pairLimitIssues(side("2026-10-01", marked), side("2026-10-02"))).toEqual([
      { field: "transactionId", issue: "one_sided_transfer" },
    ]);
    expect(pairLimitIssues(side("2026-10-01"), side("2026-10-02", marked))).toEqual([
      { field: "counterpartId", issue: "one_sided_transfer" },
    ]);
    // FR 14, AC11: a flagged one is paired, and the flag goes.
    expect(pairLimitIssues(side("2026-10-01", { state: "flagged" }), side("2026-10-02"))).toEqual([]);
    expect(pairLimitIssues(side("2026-10-01", { state: "dismissed" }), side("2026-10-02"))).toEqual([]);
    // Both limits at once: every issue is named.
    expect(pairLimitIssues(side("2026-09-01", marked), side("2026-10-15"))).toEqual([
      { field: "transactionId", issue: "one_sided_transfer" },
      { field: "counterpartId", issue: "too_far_apart" },
    ]);
  });
});
