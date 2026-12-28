import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  HISTORY_YEARS,
  NBU_RANGE_YEARS,
  historyFrom,
  historyStart,
  type PivotRate,
  type StoredHistory,
} from "../domain/index.ts";
import type { FxRateFeed, FxRateStore, FxRefreshEvent } from "./index.ts";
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
  const state = {
    stored,
    rangeFails: false,
    olderFails: false,
    calls: [] as string[],
    saved: [] as unknown[],
    past: [] as PivotRate[][],
    edges: [] as string[],
    events: [] as FxRefreshEvent[],
    delays: [] as number[],
    onOlder: async () => undefined as void,
  };
  const earlier = (a: string | null, b: string) => (a === null || b < a ? b : a);
  const keep = (rates: readonly PivotRate[]) => {
    for (const r of rates) {
      const of = r.source === "ECB" ? "ecbFirst" : "nbuFirst";
      state.stored = { ...state.stored, [of]: earlier(state.stored[of], r.date) };
    }
  };
  const feed: FxRateFeed = {
    name: "scripted",
    async dailyRates(date) {
      state.calls.push(date);
      return [rate("USD", date)];
    },
    // As the live pair does: the NBU gives at most 3 years of the asked range, the ECB all of it.
    async ratesBetween(from, to) {
      state.calls.push(`${from}..${to}`);
      if (state.rangeFails) throw new Error("too large");
      const recent = historyStart(to, NBU_RANGE_YEARS);
      return [
        rate("USD", from > recent ? from : recent),
        rate("USD", to),
        { ...rate("USD", from), source: "ECB", base: "EUR" },
        { ...rate("HRK", "2022-12-31"), source: "ECB", base: "EUR" },
        { ...rate("HRK", "2023-01-01"), source: "ECB", base: "EUR" },
      ];
    },
    async olderRates(from, to) {
      state.calls.push(`older ${from}..${to}`);
      await state.onOlder();
      if (state.olderFails) throw new TypeError("secret body of the answer");
      return [rate("USD", from), rate("USD", to)];
    },
  };
  const store: FxRateStore = {
    async saveUpdate(update) {
      state.saved.push(update);
      keep(update.rates);
    },
    async savePast(rates) {
      state.past.push([...rates]);
      keep(rates);
    },
    storedHistory: async (edge) => {
      state.edges.push(edge);
      return state.stored;
    },
    lastSuccessAt: async () => null,
    claimStaleAlert: async () => false,
    releaseStaleAlert: async () => undefined,
    ratesOnOrBefore: async () => null,
    ratesOnOrBeforeEach: async () => [],
  };
  const clock = {
    now: () => now,
    setTimeout: (_: () => void, ms: number) => state.delays.push(ms),
    clearTimeout: () => undefined,
  };
  const report = (event: FxRefreshEvent) => void state.events.push(event);
  return { state, feed, store, clock, report, nextDay: () => (now += DAY) };
}

const EMPTY: StoredHistory = { nbuFirst: null, ecbFirst: null, nbuMissingFrom: null };
const FULL: StoredHistory = { nbuFirst: "2014-12-29", ecbFirst: "2015-01-02", nbuMissingFrom: null };
const ALL = "2014-12-29..2026-12-28";
const OLDER = [
  "older 2020-12-29..2023-12-28",
  "older 2017-12-29..2020-12-28",
  "older 2014-12-29..2017-12-28",
];

describe("VAL-05@accounts: which days an update asks for", () => {
  it("VAL-05@accounts FR 2: the edge is 12 years back; one NBU part is never more than 3 years", () => {
    expect([HISTORY_YEARS, NBU_RANGE_YEARS]).toEqual([12, 3]);
    expect(historyStart(TODAY)).toBe("2014-12-29");
    expect(historyStart(TODAY, NBU_RANGE_YEARS)).toBe("2023-12-29");
    expect(historyStart("2028-02-29", NBU_RANGE_YEARS)).toBe("2025-03-02");
  });

  it("VAL-05@accounts FR 1: all 12 years while the ECB does not reach them, 3 while the NBU's newest do not, the missed days, else today", () => {
    expect(historyFrom(TODAY, EMPTY)).toBe("2014-12-29");
    expect(historyFrom(TODAY, { ...FULL, ecbFirst: "2023-12-29" })).toBe("2014-12-29");
    expect(historyFrom(TODAY, { ...FULL, ecbFirst: null })).toBe("2014-12-29");
    expect(historyFrom(TODAY, { ...FULL, nbuFirst: null })).toBe("2023-12-29");
    expect(historyFrom(TODAY, { ...FULL, nbuFirst: "2024-01-06" })).toBe("2023-12-29");
    // The older NBU parts are not the business of this request.
    expect(historyFrom(TODAY, { ...FULL, nbuFirst: "2024-01-05" })).toBeNull();
    expect(historyFrom(TODAY, { ...FULL, nbuMissingFrom: "2026-12-20" })).toBe("2026-12-20");
    expect(historyFrom(TODAY, FULL)).toBeNull();
  });

  it("VAL-05@accounts AC7: one request for the newest part, saved as the update, then 3 older NBU parts, newest first, each saved on its own", async () => {
    const { state, feed, store, clock, report } = setup(EMPTY);
    await expect(refreshRates({ feed, store, clock, report })).resolves.toBe(3);
    expect(state.calls).toEqual([ALL, ...OLDER]);
    expect(state.saved).toHaveLength(1);
    expect(state.past.map((part) => part.map((r) => r.date))).toEqual([
      ["2020-12-29", "2023-12-28"],
      ["2017-12-29", "2020-12-28"],
      ["2014-12-29", "2017-12-28"],
    ]);
    const [update] = state.saved as { rates: PivotRate[]; keepStoredBefore?: string }[];
    expect(update!.keepStoredBefore).toBe(TODAY);
    expect(update!.rates.filter((r) => r.currency === "HRK").map((r) => r.date)).toEqual(["2022-12-31"]);
  });

  it("VAL-05@accounts FR 1: missed days are searched only in the newest 3 years", async () => {
    const { state, feed, store, clock } = setup(FULL);
    await refreshRates({ feed, store, clock });
    expect(state.edges[0]).toBe("2023-12-29");
  });

  it("VAL-05@accounts FR 2: with the history stored an update is today's daily request, as before", async () => {
    const { state, feed, store, clock } = setup(FULL);
    await refreshRates({ feed, store, clock });
    expect(state.calls).toEqual([TODAY]);
    expect(state.saved[0]).not.toHaveProperty("keepStoredBefore");
  });

  it("VAL-05@accounts AC8: a failed older part is not a failed update: no retry that day, no later part; the next day goes on from the oldest stored day", async () => {
    const { state, feed, store, clock, report, nextDay } = setup(EMPTY);
    state.olderFails = true;
    const loop = startFxRefresh({ feed, store, clock, report });
    await expect(loop.attempt()).resolves.toBe("updated");
    expect(state.calls).toEqual([ALL, OLDER[0]]);
    expect(state.events).toEqual([
      { kind: "past-failed", errorClass: "TypeError" },
      { kind: "updated", currencies: 3 },
    ]);
    expect(state.delays.at(-1)).toBe(DAY);
    state.olderFails = false;
    state.calls.length = 0;
    nextDay();
    await loop.attempt();
    await loop.stop();
    expect(state.calls).toEqual([
      "2026-12-29",
      "older 2020-12-29..2023-12-28",
      "older 2017-12-29..2020-12-28",
      // The edge moved a day with today.
      "older 2014-12-30..2017-12-28",
    ]);
  });

  it("VAL-05@accounts FR 4: after a failed first request the retry asks for today only and loads nothing older; the next daily update tries the past again", async () => {
    const { state, feed, store, clock, report, nextDay } = setup(EMPTY);
    state.rangeFails = true;
    const loop = startFxRefresh({ feed, store, clock, report });
    await expect(loop.attempt()).resolves.toBe("failed");
    await expect(loop.attempt()).resolves.toBe("updated");
    expect(state.calls).toEqual([ALL, TODAY]);
    state.rangeFails = false;
    state.calls.length = 0;
    nextDay();
    await expect(loop.attempt()).resolves.toBe("updated");
    await loop.stop();
    expect(state.calls[0]).toBe("2014-12-30..2026-12-29");
  });

  it("VAL-05@accounts FR 1: an older part stores no rate of a withdrawn currency from its withdrawal day on", async () => {
    const { state, feed, store, clock } = setup({ ...FULL, nbuFirst: "2023-12-29" });
    const olderRates = async (from: string, to: string) => [
      rate("USD", from),
      rate("USD", to),
      rate("HRK", "2022-12-31"),
      rate("HRK", "2023-01-01"),
    ];
    await refreshRates({ feed: { ...feed, olderRates }, store, clock });
    expect(state.past[0]!.filter((r) => r.currency === "HRK").map((r) => r.date)).toEqual(["2022-12-31"]);
  });

  it("VAL-05@accounts FR 2: an older part that is empty or holds a later day is not stored and stops the loading", async () => {
    for (const answer of [[], [rate("USD", "2023-12-28"), rate("USD", "2023-12-29")]]) {
      const { state, feed, store, clock, report } = setup({ ...FULL, nbuFirst: "2023-12-29" });
      let asked = 0;
      const olderRates = async () => {
        asked += 1;
        return answer;
      };
      await refreshRates({ feed: { ...feed, olderRates }, store, clock, report });
      expect(state.past).toEqual([]);
      expect(asked).toBe(1);
      expect(state.events).toEqual([{ kind: "past-failed", errorClass: "Error" }]);
    }
  });

  it("VAL-05@accounts FR 2: a history that begins within 7 days of the edge asks the NBU for nothing older", async () => {
    const asked = async (nbuFirst: string) => {
      const { state, feed, store, clock } = setup({ ...FULL, nbuFirst });
      await refreshRates({ feed, store, clock });
      return state.calls.filter((c) => c.startsWith("older"));
    };
    expect(await asked("2015-01-05")).toEqual([]);
    expect(await asked("2015-01-06")).toEqual(["older 2014-12-29..2015-01-05"]);
  });

  it("VAL-05@accounts FR 2: stop() waits for the part in progress and starts no new one", async () => {
    const { state, feed, store, clock, report } = setup(EMPTY);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const inPart = new Promise<void>((resolve) => (started = resolve));
    state.onOlder = async () => {
      started();
      await gate;
    };
    const loop = startFxRefresh({ feed, store, clock, report });
    const attempt = loop.attempt();
    await inPart;
    let stopped = false;
    const stopping = loop.stop().then(() => (stopped = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(stopped).toBe(false);
    release();
    await stopping;
    await attempt;
    expect(state.calls).toEqual([ALL, OLDER[0]]);
    expect(state.past).toHaveLength(1);
  });
});
