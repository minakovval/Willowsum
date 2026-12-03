import { describe, expect, it } from "vitest";
import { BALANCE_HISTORY_POINTS_MAX, BALANCE_RANGES, balanceHistoryDates } from "./index.ts";

/**
 * GRID-02@PoC FR 16 (server part): the dates of the account card's balance chart for «1М · 3М · 1Р · Усе» — a fixed,
 * bounded set of points per range, the last one today. Pure dates; the clock is the test's own.
 */
const TODAY = "2026-12-03";
const OPENED = "2020-01-15";

describe("GRID-02@PoC FR 16: balance chart dates", () => {
  it("GRID-02@PoC FR 16: «1М» is daily from a month ago to today", () => {
    const { step, dates } = balanceHistoryDates("1m", TODAY, OPENED);
    expect(step).toEqual({ unit: "day", size: 1 });
    expect(dates[0]).toBe("2026-11-03");
    expect(dates.at(-1)).toBe(TODAY);
    expect(dates).toHaveLength(31);
    expect(dates[1]).toBe("2026-11-04");
  });

  it("GRID-02@PoC FR 16: «3М» is daily from three months ago to today", () => {
    const { step, dates } = balanceHistoryDates("3m", TODAY, OPENED);
    expect(step).toEqual({ unit: "day", size: 1 });
    expect(dates[0]).toBe("2026-09-03");
    expect(dates.at(-1)).toBe(TODAY);
    expect(dates).toHaveLength(92);
  });

  it("GRID-02@PoC FR 16: «1Р» is weekly back from today, starting a year ago", () => {
    const { step, dates } = balanceHistoryDates("1y", TODAY, OPENED);
    expect(step).toEqual({ unit: "week", size: 1 });
    expect(dates[0]).toBe("2025-12-03");
    expect(dates.at(-1)).toBe(TODAY);
    expect(dates.at(-2)).toBe("2026-11-26");
    expect(dates.length).toBeLessThanOrEqual(54);
  });

  it("GRID-02@PoC FR 16: «Усе» is monthly from the account's opening to today", () => {
    const { step, dates } = balanceHistoryDates("all", TODAY, "2025-03-31");
    expect(step).toEqual({ unit: "month", size: 1 });
    expect(dates[0]).toBe("2025-03-31");
    expect(dates.at(-1)).toBe(TODAY);
    expect(dates.at(-2)).toBe("2026-11-03");
    expect(dates).toContain("2026-02-03");
    // From a month end, a shorter month clamps to its last day, and the later points do not drift.
    expect(balanceHistoryDates("all", "2026-03-31", "2025-12-31").dates).toEqual([
      "2025-12-31",
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
    ]);
  });

  it("GRID-02@PoC FR 16: a range never starts before the account's opening", () => {
    const { dates } = balanceHistoryDates("3m", TODAY, "2026-11-20");
    expect(dates[0]).toBe("2026-11-20");
    expect(dates).toHaveLength(14);
    // Opened tomorrow (the one-day slack of the form): one point, today.
    expect(balanceHistoryDates("1y", TODAY, "2026-12-04").dates).toEqual([TODAY]);
  });

  it("GRID-02@PoC FR 16: every range stays within the cap; «Усе» over decades widens its step", () => {
    for (const range of BALANCE_RANGES) {
      const { dates } = balanceHistoryDates(range, TODAY, "1950-01-01");
      expect(dates.length, range).toBeLessThanOrEqual(BALANCE_HISTORY_POINTS_MAX);
      expect(dates.at(-1), range).toBe(TODAY);
      expect([...dates].sort(), range).toEqual(dates);
      expect(new Set(dates).size, range).toBe(dates.length);
    }
    const all = balanceHistoryDates("all", TODAY, "1950-01-01");
    expect(all.step.unit).toBe("month");
    expect(all.step.size).toBeGreaterThan(1);
    expect(all.dates[0]).toBe("1950-01-01");
  });
});
