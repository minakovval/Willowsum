import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { GAP_DAYS, historyWindows, interruption, trackPayment, type AccountBreak } from "./index.ts";

/**
 * BUD-07@poc EC6, EC7: a series found in old history — its account has no transactions where the next charge should have
 * been. Synthetic data.
 */
const gap = (after: string, until: string | null, dense = true, accountId = "a1"): AccountBreak => ({
  accountId,
  after,
  until,
  dense,
});

describe("BUD-07@poc EC6: the account has no transactions where the next charge should have been", () => {
  it("BUD-07@poc EC6: a break of 35 days or more that begins by one interval + 3 days after the latest charge", () => {
    expect(GAP_DAYS).toBe(35);
    // Monthly, latest 14 December 2025: the next charge should have come by 17 January 2026.
    const at = (after: string, until: string | null) =>
      interruption("2025-12-14", "month", "a1", [gap(after, until)], "2026-12-22");
    expect(at("2025-12-31", null)).not.toBeNull();
    expect(at("2025-12-14", "2026-01-18")).not.toBeNull();
    expect(at("2026-01-17", "2026-02-21")).not.toBeNull();
    expect(at("2026-01-18", null)).toBeNull();
    expect(at("2025-12-31", "2026-02-03")).toBeNull();
    // A break before the latest charge says nothing about the next one; another account's break neither.
    expect(at("2025-10-01", "2025-11-14")).toBeNull();
    expect(interruption("2025-12-14", "month", "a2", [gap("2025-12-31", null)], "2026-12-22")).toBeNull();
  });

  it("BUD-07@poc EC6: a break that lasts to today is measured up to today — 34 days are not yet a break", () => {
    // The gym charged last on 12 October; the account's latest transaction is 13 October.
    const at = (today: string) => interruption("2026-10-12", "month", "a1", [gap("2026-10-13", null)], today);
    expect(at("2026-11-16")).toBeNull();
    expect(at("2026-11-17")).not.toBeNull();
  });

  it("BUD-07@poc EC7: a yearly series", () => {
    expect(interruption("2025-03-05", "year", "a1", [gap("2025-12-31", null)], "2026-12-22")).not.toBeNull();
    expect(interruption("2024-03-05", "year", "a1", [gap("2025-12-31", null)], "2026-12-22")).toBeNull();
  });
});

describe("BUD-07@poc FR 1: the days read before each account's history breaks off", () => {
  const windows = (breaks: readonly AccountBreak[]) => historyWindows(breaks, "2026-12-22", 430);

  it("BUD-07@poc FR 1: 430 days ending at the latest break; an account still going on has none", () => {
    expect(
      windows([
        gap("2025-12-31", "2026-12-22"),
        gap("2026-12-22", null, false),
        gap("2026-12-21", null, true, "live"),
      ]),
    ).toEqual([{ accountId: "a1", from: "2024-10-28", to: "2025-12-31" }]);
  });

  it("BUD-07@poc FR 1: single transactions entered by hand after the break do not hide the history", () => {
    expect(
      windows([
        gap("2025-12-31", "2026-07-01"),
        gap("2026-07-01", "2026-10-01", false),
        gap("2026-10-01", null, false),
      ]),
    ).toEqual([{ accountId: "a1", from: "2024-10-28", to: "2025-12-31" }]);
  });

  it("BUD-07@poc FR 1: an account with only scattered transactions is read up to its latest break", () => {
    expect(windows([gap("2025-05-01", "2025-09-01", false), gap("2025-09-01", null, false)])).toEqual([
      { accountId: "a1", from: "2024-06-29", to: "2025-09-01" },
    ]);
  });
});

describe("BUD-07@poc EC4: a payment confirmed from old history has no misses of the time without data", () => {
  it("BUD-07@poc EC4: anchored a year before the day added — nothing overdue, the next charge is ahead", () => {
    const t = trackPayment({
      frequency: "month",
      anchorDate: "2025-12-14",
      endDate: null,
      createdOn: "2026-12-22",
      keptOn: null,
      type: "expense",
      base: Money.of("9.99", "EUR"),
      variable: false,
      marks: new Map(),
      candidates: [],
      from: "2025-10-19",
      today: "2026-12-22",
    });
    expect(t.charges.map((c) => [c.dueOn, c.status])).toEqual([["2027-01-14", "expected"]]);
    expect(t.missesInRow).toBe(0);
    expect(t.state).toBe("active");
  });
});
