import { describe, expect, it } from "vitest";
import { STALE_RATE_WORKING_DAYS, rateIsStale } from "./index.ts";

/** INV-02@accounts FR 5, the pure rule. 2026-11-09 is a Monday. */
describe("INV-02@accounts: a stale rate", () => {
  it("INV-02@accounts FR 5: more than 3 working days after the rate's date is stale, 3 is not", () => {
    expect(STALE_RATE_WORKING_DAYS).toBe(3);
    expect(rateIsStale("2026-11-09", "2026-11-09")).toBe(false);
    expect(rateIsStale("2026-11-09", "2026-11-12")).toBe(false); // Tue, Wed, Thu
    expect(rateIsStale("2026-11-09", "2026-11-13")).toBe(true); // + Fri
    expect(rateIsStale("2020-01-06", "2026-11-13")).toBe(true);
    expect(rateIsStale("2026-11-13", "2026-11-09")).toBe(false); // a rate after the date is not older
  });

  it("INV-02@accounts FR 5: Saturdays and Sundays do not count", () => {
    expect(rateIsStale("2026-11-13", "2026-11-18")).toBe(false); // Fri → Wed: Mon, Tue, Wed
    expect(rateIsStale("2026-11-13", "2026-11-19")).toBe(true); // → Thu
  });

  it("INV-02@accounts EC1: a weekend and a holiday keep the last published rate without the mark up to 3 working days", () => {
    expect(rateIsStale("2026-11-13", "2026-11-14")).toBe(false);
    expect(rateIsStale("2026-11-13", "2026-11-15")).toBe(false);
    // Christmas 2026: the last rate is of Thu 24 December; Fri 25 is a holiday, the weekend does not count.
    expect(rateIsStale("2026-12-24", "2026-12-29")).toBe(false);
    expect(rateIsStale("2026-12-24", "2026-12-30")).toBe(true);
  });
});
