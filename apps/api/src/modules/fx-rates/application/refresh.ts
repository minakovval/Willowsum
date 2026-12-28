import {
  HISTORY_SLACK_DAYS,
  NBU_RANGE_YEARS,
  addDays,
  historyFrom,
  historyStart,
  kyivDate,
  quotedCurrencyOn,
  retryDelayMs,
  REFRESH_INTERVAL_MS,
  STALE_AFTER_MS,
  stalePeriodKey,
} from "../domain/index.ts";
import type { FxClock, FxRateFeed, FxRateStore, FxRefreshEvent, FxStaleAlert } from "./ports.ts";

/** The first attempt waits a minute after the start, and only when the last success is 24 h old or more (FR 2). */
export const FIRST_ATTEMPT_DELAY_MS = 60 * 1000;

/** The retry loop of a daily update: what it runs, and when that last succeeded. */
export interface DailyRefreshDeps {
  /** One update; resolves with the number of values stored. */
  readonly work: (stopping: () => boolean) => Promise<number>;
  readonly store: Pick<FxRateStore, "lastSuccessAt" | "claimStaleAlert" | "releaseStaleAlert">;
  readonly clock: FxClock;
  readonly report: (event: FxRefreshEvent) => void;
  /** The alert letter to the product owner; without it (no recipient configured) only the log event remains. */
  readonly alert?: FxStaleAlert;
  /** Wraps each attempt (the scheduler traces it as a scheduled task). */
  readonly run?: <T>(work: () => Promise<T>) => Promise<T>;
}

export interface FxRefreshDeps extends Omit<DailyRefreshDeps, "work" | "store"> {
  readonly feed: FxRateFeed;
  readonly store: FxRateStore;
}

/** What one update run leaves for the next: whether loading the past failed, so a retry asks for today only. */
export interface PastRetry {
  todayOnly: boolean;
}

/**
 * One update (VAL-05 FR 1, AC1): the official rates of every currency the source publishes for today's date
 * in Kyiv, stored with their date and source. Idempotent: a second run on the same day rewrites the same rows.
 * While the past is missing (`historyFrom`) the same one request per source asks for it too. If that fails, the
 * retries ask for today only, so a big answer that keeps failing never costs today's rates; the past is tried
 * again by the next daily update. Once it is stored, the NBU's older years are loaded (`loadOlder`).
 */
export async function refreshRates(
  deps: Pick<FxRefreshDeps, "feed" | "store" | "clock"> & Partial<Pick<FxRefreshDeps, "report">>,
  retry: PastRetry = { todayOnly: false },
  stopping: () => boolean = () => false,
): Promise<number> {
  const now = deps.clock.now();
  const date = kyivDate(now);
  const todayOnly = retry.todayOnly;
  const from =
    !todayOnly && deps.feed.ratesBetween && deps.store.storedHistory
      ? historyFrom(date, await deps.store.storedHistory(historyStart(date, NBU_RANGE_YEARS), date))
      : null;
  try {
    const answer =
      from === null ? await deps.feed.dailyRates(date) : await deps.feed.ratesBetween!(from, date);
    // Owner decision 2026-12-04 («1а»): a rate of a withdrawn currency dated after its withdrawal (HRK from
    // 2023-01-01) is skipped, as a unit the platform does not know is.
    const rates = answer.filter((r) => quotedCurrencyOn(r.currency, r.date));
    if (rates.length === 0) throw new Error("The feed returned no rates");
    if (rates.some((r) => r.date > date)) throw new Error("A rate of a later date is never stored");
    await deps.store.saveUpdate({
      rates,
      feed: deps.feed.name,
      requestedDate: date,
      completedAt: now,
      ...(from === null ? {} : { keepStoredBefore: date }),
    });
    retry.todayOnly = false;
    // A retry of a failed first request asks for today and nothing else.
    if (!todayOnly) await loadOlder(deps, date, stopping);
    return new Set(rates.map((r) => `${r.base ?? "UAH"}|${r.currency}`)).size;
  } catch (error) {
    if (from !== null) retry.todayOnly = true;
    throw error;
  }
}

const classOf = (error: unknown): string =>
  error instanceof Error ? error.constructor.name || error.name : typeof error;

/**
 * The NBU's years older than one request holds (VAL-05@accounts FR 2, owner decision 2026-12-28): from the oldest
 * stored day back to the edge, newest part first, one after another, each stored as it comes, so a part is never
 * asked twice and only one answer is in memory. A failure is not a failed update: today's rates are stored, so
 * nothing more is asked that day and the next daily update goes on from the oldest stored day.
 */
async function loadOlder(
  deps: Pick<FxRefreshDeps, "feed" | "store"> & Partial<Pick<FxRefreshDeps, "report">>,
  today: string,
  stopping: () => boolean,
): Promise<void> {
  const { feed, store } = deps;
  if (!feed.olderRates || !store.storedHistory || !store.savePast) return;
  try {
    const edge = historyStart(today);
    const { nbuFirst } = await store.storedHistory(historyStart(today, NBU_RANGE_YEARS), today);
    if (nbuFirst === null) return;
    let to = addDays(nbuFirst, -1);
    while (to >= addDays(edge, HISTORY_SLACK_DAYS) && !stopping()) {
      const start = historyStart(to, NBU_RANGE_YEARS);
      const from = start > edge ? start : edge;
      const rates = (await feed.olderRates(from, to)).filter((r) => quotedCurrencyOn(r.currency, r.date));
      if (rates.length === 0 || rates.some((r) => r.date > to)) throw new Error("A wrong older part");
      await store.savePast(rates);
      to = addDays(from, -1);
    }
  } catch (error) {
    deps.report?.({ kind: "past-failed", errorClass: classOf(error) });
  }
}

async function sendAlertOnce(
  deps: DailyRefreshDeps,
  alert: FxStaleAlert,
  lastSuccessAt: number | null,
  failures: number,
  now: number,
): Promise<void> {
  const period = stalePeriodKey(lastSuccessAt);
  try {
    if (!(await deps.store.claimStaleAlert(period, now))) return;
  } catch (error) {
    deps.report({ kind: "alert-failed", errorClass: classOf(error) });
    return;
  }
  try {
    await alert({ lastSuccessAt, failures });
    deps.report({ kind: "alert-sent" });
  } catch (error) {
    deps.report({ kind: "alert-failed", errorClass: classOf(error) });
    await deps.store.releaseStaleAlert(period).catch(() => undefined);
  }
}

export type FxAttemptOutcome = "updated" | "failed";

export interface FxRefreshLoop {
  /** One attempt now (the timer calls it too); resolves with its outcome. */
  attempt(): Promise<FxAttemptOutcome>;
  /** No more attempts; resolves when an attempt in progress has finished. */
  stop(): Promise<void>;
}

/**
 * The daily background task with retries (VAL-05 FR 1, FR 2, FR 4; AC1, AC2). After a success the next update
 * is a day later. After a failure it is retried: three times at a short pause, then at 1 h, 2 h, 4 h, … but never
 * more than 24 h apart, and never later than the moment the 24 h run out. Once 24 h have passed without a successful update, every failed attempt reports a
 * `stale` event (an error-level event in the server log), and the first of them in a stale period sends the one
 * alert letter of that period (claimed in the store, so a restart or a second scheduler sends no second letter).
 */
export function startFxRefresh(
  deps: FxRefreshDeps,
  options: { readonly firstDelayMs?: number } = {},
): FxRefreshLoop {
  const retry: PastRetry = { todayOnly: false };
  return startDailyRefresh({ ...deps, work: (stopping) => refreshRates(deps, retry, stopping) }, options);
}

/** The loop itself, shared with the market price feed (INV-02@accounts). */
export function startDailyRefresh(
  deps: DailyRefreshDeps,
  options: { readonly firstDelayMs?: number } = {},
): FxRefreshLoop {
  const startedAt = deps.clock.now();
  const run = deps.run ?? (<T>(work: () => Promise<T>) => work());
  let failures = 0;
  let timer: unknown;
  let stopped = false;
  let running: Promise<FxAttemptOutcome> | undefined;
  /** When the 24 h of FR 4 run out in the current period without success; a retry is never armed past it. */
  let staleAt: number | undefined;

  const arm = (delay: number, first = false) => {
    if (stopped) return;
    timer = deps.clock.setTimeout(() => {
      void (first ? due() : attempt());
    }, delay);
    (timer as { unref?: () => void } | undefined)?.unref?.();
  };

  const once = async (): Promise<FxAttemptOutcome> => {
    try {
      const currencies = await run(() => deps.work(() => stopped));
      failures = 0;
      staleAt = undefined;
      deps.report({ kind: "updated", currencies });
      return "updated";
    } catch (error) {
      failures += 1;
      const errorClass = classOf(error);
      deps.report({ kind: "failed", failures, errorClass });
      const last = await deps.store.lastSuccessAt().catch(() => null);
      const now = deps.clock.now();
      // FR 4: 24 h after the last successful update (before the first success: after the start).
      staleAt = (last ?? startedAt) + STALE_AFTER_MS;
      if (now >= staleAt) {
        deps.report({ kind: "stale", failures });
        if (deps.alert) await sendAlertOnce(deps, deps.alert, last, failures, now);
      }
      return "failed";
    }
  };

  const attempt = (): Promise<FxAttemptOutcome> => {
    running ??= once().then((outcome) => {
      running = undefined;
      if (timer !== undefined) deps.clock.clearTimeout(timer);
      const now = deps.clock.now();
      // A retry is never armed past the moment the 24 h run out, so the event and the letter come exactly then.
      arm(
        outcome === "updated"
          ? REFRESH_INTERVAL_MS
          : staleAt !== undefined && staleAt > now
            ? Math.min(retryDelayMs(failures), staleAt - now)
            : retryDelayMs(failures),
      );
      return outcome;
    });
    return running;
  };

  /**
   * A timer fired (VAL-05 FR 2, owner decision 2026-11-16): the NBU is asked at most once a day, so a start less than 24 h
   * after the last successful update waits for the rest of the 24 h instead of asking. Retries and the daily
   * timer armed after an attempt are not held back: they follow a failure or a success of this process.
   */
  const due = async (): Promise<void> => {
    if (stopped) return;
    const last = await deps.store.lastSuccessAt().catch(() => null);
    if (stopped) return; // stop() came while the store was read: no request after it
    const wait = last === null ? 0 : last + REFRESH_INTERVAL_MS - deps.clock.now();
    if (wait > 0) {
      arm(wait, true);
      return;
    }
    await attempt();
  };

  arm(options.firstDelayMs ?? FIRST_ATTEMPT_DELAY_MS, true);
  return {
    attempt,
    async stop() {
      stopped = true;
      if (timer !== undefined) deps.clock.clearTimeout(timer);
      await running;
    },
  };
}
