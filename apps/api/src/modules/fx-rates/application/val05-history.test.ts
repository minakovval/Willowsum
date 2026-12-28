import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { historyFrom, historyStart, type PivotRate, type StoredHistory } from "../domain/index.ts";
import type { FxRateFeed, FxRateStore } from "./index.ts";
import { refreshRates, startFxRefresh } from "./index.ts";

/** What one update asks the sources for while the past is missing (VAL-05@accounts, FR 2: one request a day). */
const T0 = Date.UTC(2026, 11, 28, 8, 0);
const TODAY = "2026-12-28";
const DAY = 24 * 60 * 60 * 1000;
const rate = (currency: string, date: string): PivotRate => ({
  currency,
  rate: new Decimal("2"),
  date,
  source: "NBU",
});

function setup(stored: StoredHistory) {
  let now = T0;
  const state = { stored, rangeFails: false, calls: [] as string[], saved: [] as unknown[] };
  const feed: FxRateFeed = {
    name: "scripted",
    async dailyRates(date) {
      state.calls.push(date);
      return [rate("USD", date)];
    },
    async ratesBetween(from, to) {
      state.calls.push(`${from}..${to}`);
      if (state.rangeFails) throw new Error("too large");
      return [rate("USD", from), rate("USD", to), rate("HRK", "2022-12-31"), rate("HRK", "2023-01-01")];
    },
  };
  const store: FxRateStore = {
    async saveUpdate(update) {
      state.saved.push(update);
    },
    storedHistory: async () => state.stored,
    lastSuccessAt: async () => null,
    claimStaleAlert: async () => false,
    releaseStaleAlert: async () => undefined,
    ratesOnOrBefore: async () => null,
    ratesOnOrBeforeEach: async () => [],
  };
  const clock = { now: () => now, setTimeout: () => 0, clearTimeout: () => undefined };
  return { state, feed, store, clock, nextDay: () => (now += DAY) };
}

const EMPTY: StoredHistory = { nbuFirst: null, ecbFirst: null, nbuMissingFrom: null };
const FULL: StoredHistory = { nbuFirst: "2023-12-29", ecbFirst: "2024-01-02", nbuMissingFrom: null };

describe("VAL-05@accounts: which days an update asks for", () => {
  it("VAL-05@accounts FR 2: the edge is 3 years back, never more than 3 years up to today", () => {
    expect(historyStart(TODAY)).toBe("2023-12-29");
    expect(historyStart("2028-02-29")).toBe("2025-03-02");
  });

  it("VAL-05@accounts FR 1: the whole history while a source does not reach the edge, the missed days, else today", () => {
    expect(historyFrom(TODAY, EMPTY)).toBe("2023-12-29");
    expect(historyFrom(TODAY, { ...FULL, nbuFirst: "2024-01-06" })).toBe("2023-12-29");
    expect(historyFrom(TODAY, { ...FULL, ecbFirst: "2026-12-01" })).toBe("2023-12-29");
    expect(historyFrom(TODAY, { ...FULL, ecbFirst: null })).toBe("2023-12-29");
    expect(historyFrom(TODAY, { ...FULL, nbuFirst: "2024-01-05" })).toBeNull();
    expect(historyFrom(TODAY, { ...FULL, nbuMissingFrom: "2026-12-20" })).toBe("2026-12-20");
    expect(historyFrom(TODAY, FULL)).toBeNull();
  });

  it("VAL-05@accounts FR 2: a range update is one range request, no daily one; past rows are kept, HRK from 2023 is dropped", async () => {
    const { state, feed, store, clock } = setup(EMPTY);
    await expect(refreshRates({ feed, store, clock })).resolves.toBe(2);
    expect(state.calls).toEqual(["2023-12-29..2026-12-28"]);
    const [update] = state.saved as { rates: PivotRate[]; keepStoredBefore?: string }[];
    expect(update!.keepStoredBefore).toBe(TODAY);
    expect(update!.rates.map((r) => `${r.currency} ${r.date}`)).toEqual([
      "USD 2023-12-29",
      "USD 2026-12-28",
      "HRK 2022-12-31",
    ]);
  });

  it("VAL-05@accounts FR 2: with the history stored an update is today's daily request, as before", async () => {
    const { state, feed, store, clock } = setup(FULL);
    await refreshRates({ feed, store, clock });
    expect(state.calls).toEqual([TODAY]);
    expect(state.saved[0]).not.toHaveProperty("keepStoredBefore");
  });

  it("VAL-05@accounts FR 4: after a failed load of the past the retry asks for today only; the next daily update tries the past again", async () => {
    const { state, feed, store, clock, nextDay } = setup(EMPTY);
    state.rangeFails = true;
    const loop = startFxRefresh({ feed, store, clock, report: () => undefined });
    await expect(loop.attempt()).resolves.toBe("failed");
    await expect(loop.attempt()).resolves.toBe("updated");
    state.rangeFails = false;
    nextDay();
    await expect(loop.attempt()).resolves.toBe("updated");
    await loop.stop();
    expect(state.calls).toEqual(["2023-12-29..2026-12-28", TODAY, "2023-12-30..2026-12-29"]);
  });
});
