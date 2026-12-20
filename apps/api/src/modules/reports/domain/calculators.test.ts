import { describe, expect, it } from "vitest";
import { monthEnds } from "./calculators.ts";

describe("ARC-10@accounts FR 2: the dates the history snapshot reads", () => {
  it("ARC-10@accounts FR 2: the history reads the end of each of the last months and today for the current one", () => {
    expect(monthEnds("2026-03-15", 4)).toEqual(["2025-12-31", "2026-01-31", "2026-02-28", "2026-03-15"]);
  });

  it("ARC-10@accounts FR 2: a leap February ends on the 29th and twelve months cross the year", () => {
    const dates = monthEnds("2024-03-01");
    expect(dates).toHaveLength(12);
    expect(dates[0]).toBe("2023-04-30");
    expect(dates).toContain("2024-02-29");
    expect(dates.at(-1)).toBe("2024-03-01");
  });
});
