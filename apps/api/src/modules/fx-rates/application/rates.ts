import { convert, type Conversion, type ExchangeRate, type Money } from "@willowsum/domain-kernel";
import {
  ECB_BASE,
  PIVOT_CURRENCY,
  RateUnavailableError,
  crossRate,
  ecbIsCurrent,
  fixedConversionRate,
  quotedOn,
  rateCoversDate,
  rateIsStale,
  todayRateIsApproximate,
  STALE_AFTER_MS,
  stillPublishes,
} from "../domain/index.ts";
import type { FxRateStore, RatesOfDate } from "./ports.ts";

/** Freshness of the rates: when the last successful update finished (users see «оновлено <дата і час>»). */
export interface FxFreshness {
  /** ISO 8601 (UTC) of the last successful update, or null before the first one. */
  readonly updatedAt: string | null;
  /** True when there has been no successful update for 24 h or more. */
  readonly stale: boolean;
}

export interface QuotedRate extends FxFreshness {
  readonly rate: ExchangeRate;
}

export interface FxConversion extends FxFreshness {
  readonly conversion: Conversion;
  /**
   * The rate is more than 3 working days older than the date asked: «Застарілий курс від <conversion.rate.date>»
   * (INV-02@accounts FR 5). Unlike `stale`, which is about the last update of any rate.
   */
  readonly rateStale: boolean;
}

/**
 * Reading rates for display (VAL-05 FR 3, FR 4; business rules). Reads only the stored history, never the
 * provider: a provider outage does not block viewing, the last successful rates are used with the date of the
 * last update (AC4). A rate of the requested date, or else the nearest earlier one (the conversion is then marked
 * approximate). Every pair is a cross rate through the hryvnia on one date and from one source (AC5).
 */
export interface FxRates {
  rate(from: string, to: string, date: string): Promise<QuotedRate>;
  /**
   * Many rates in one read of the history (DAT-01@PoC FR 12: list totals): for each request the rate of its date
   * or the nearest earlier one, and null — never a zero rate and never a later date's rate — when there is none.
   * `from` and `to` differ. A database error rejects the whole call; it is never turned into null.
   */
  rates(requests: readonly RateRequest[]): Promise<(ExchangeRate | null)[]>;
  /**
   * Converts for display; the result keeps the rate, its date and its source (amounts stay in their currency).
   * `approximate` — the nearest earlier rate was used; a weekend's rate of the previous working day is not
   * approximate (VAL-04@PoC AC4).
   */
  convert(amount: Money, to: string, date: string): Promise<FxConversion>;
  freshness(): Promise<FxFreshness>;
}

/** One rate a caller needs: `from` → `to` on `date` (YYYY-MM-DD). */
export interface RateRequest {
  readonly from: string;
  readonly to: string;
  readonly date: string;
}

/** The currencies the ECB must quote for a pair without the hryvnia, or null (the NBU alone serves the pair). */
function ecbNeeds(from: string, to: string): string[] | null {
  if (from === PIVOT_CURRENCY || to === PIVOT_CURRENCY) return null;
  const needed = [from, to].filter((c) => c !== ECB_BASE);
  return needed.length === 0 ? null : needed;
}

/**
 * Which day of rates serves a pair (VAL-05@accounts FR 3): the ECB's when it has the pair and its day is current beside
 * the NBU's (`ecbIsCurrent`: the ECB trails the NBU by a day or a weekend), else the NBU's through the hryvnia — so
 * a currency the ECB does not publish, or a silent ECB, still leaves the pair a rate.
 */
function pick(ecb: RatesOfDate | null, nbu: RatesOfDate | null): { day: RatesOfDate; pivot: string } | null {
  if (ecb && (!nbu || ecbIsCurrent(ecb.date, nbu.date))) return { day: ecb, pivot: ECB_BASE };
  return nbu ? { day: nbu, pivot: PIVOT_CURRENCY } : null;
}

/** The currencies the third source must quote for a pair (its base is the euro; the hryvnia has a row). */
const blendedNeeds = (from: string, to: string): string[] => [from, to].filter((c) => c !== ECB_BASE);

/** Whether an official source has this day and still publishes it. */
const publishes = (day: RatesOfDate | null): boolean =>
  day !== null && stillPublishes(day.date, day.latest ?? day.date);

/**
 * Official sources first (VAL-05@accounts FR 8). The third source serves a pair only when neither the NBU nor the
 * ECB has a day for it, or each that has one no longer publishes it and the third source's day is newer. An official
 * source that lags as a whole keeps the pair.
 */
function choose(
  ecb: RatesOfDate | null,
  nbu: RatesOfDate | null,
  blended: RatesOfDate | null,
): { day: RatesOfDate; pivot: string } | null {
  const official = pick(ecb, nbu);
  if (publishes(ecb) || publishes(nbu)) return official;
  if (blended && (!official || blended.date > official.day.date)) return { day: blended, pivot: ECB_BASE };
  return official;
}

/** The amount at a quoted rate, with its marks for display. */
export function conversionOf(amount: Money, quoted: QuotedRate, date: string): FxConversion {
  const { rate, ...fresh } = quoted;
  const conversion = convert(amount, rate, date);
  // A weekend takes the previous working day's rate: that is the rate of the date (VAL-04@PoC AC4).
  return {
    conversion: { ...conversion, approximate: !rateCoversDate(rate.date, date) },
    rateStale: rateIsStale(rate.date, date),
    ...fresh,
  };
}

export function createFxRateReader(deps: { store: FxRateStore; now: () => number }): FxRates {
  const freshness = async (): Promise<FxFreshness> => {
    const last = await deps.store.lastSuccessAt();
    return {
      updatedAt: last === null ? null : new Date(last).toISOString(),
      stale: last === null || deps.now() - last >= STALE_AFTER_MS,
    };
  };
  const rate = async (from: string, to: string, date: string): Promise<QuotedRate> => {
    // A replaced currency converts to its successor at the fixed rate of the directory (ACC-06@PoC edge case 2).
    const fixed = fixedConversionRate(from, to, date);
    if (fixed) return { rate: fixed, ...(await freshness()) };
    // Owner decision 2026-12-04 («1а»): no HRK market rate from 2023-01-01, only the fixed one to EUR above.
    if (!quotedOn(from, to, date)) throw new RateUnavailableError();
    const nbu = await deps.store.ratesOnOrBefore(
      [from, to].filter((c) => c !== PIVOT_CURRENCY),
      date,
    );
    const ecbCurrencies = ecbNeeds(from, to);
    const ecb = ecbCurrencies ? await deps.store.ratesOnOrBefore(ecbCurrencies, date, "EUR") : null;
    // While an official source publishes the pair, the third source is not read at all.
    const [blended] =
      publishes(ecb) || publishes(nbu) || from === to
        ? [null]
        : await deps.store.ratesOnOrBeforeEach([
            { currencies: blendedNeeds(from, to), date, base: "BLENDED" },
          ]);
    const picked = choose(ecb, nbu, blended ?? null);
    if (!picked) throw new RateUnavailableError();
    return {
      rate: crossRate(from, to, picked.day.date, picked.day.source, picked.day.rates, picked.pivot),
      ...(await freshness()),
    };
  };
  return {
    rate,
    async rates(requests) {
      if (requests.some((r) => r.from === r.to)) throw new Error("fx-rates: a rate needs two currencies");
      // Pairs the directory of replacements fixes (ACC-06@PoC edge case 2) never read the history.
      const fixed = requests.map((r) => fixedConversionRate(r.from, r.to, r.date));
      // Owner decision 2026-12-04 («1а»): a withdrawn currency's market rate only before its withdrawal (HRK).
      const closed = requests.map((r, i) => fixed[i] === null && !quotedOn(r.from, r.to, r.date));
      const open = requests.filter((_, i) => fixed[i] === null && !closed[i]);
      // Pairs without the hryvnia also have the ECB's rates (VAL-05@accounts FR 3); all sources come from one read
      // (DAT-01@PoC FR 12: all the rates of a total in one query).
      const ecbAt = open.map((r) => ecbNeeds(r.from, r.to));
      const ecbOpen = ecbAt.flatMap((needs, i) =>
        needs ? [{ currencies: needs, date: open[i]!.date, base: "EUR" as const }] : [],
      );
      const asked = [
        ...open.map((r) => ({
          currencies: [r.from, r.to].filter((c) => c !== PIVOT_CURRENCY),
          date: r.date,
          base: "UAH" as const,
        })),
        ...ecbOpen,
        ...open.map((r) => ({
          currencies: blendedNeeds(r.from, r.to),
          date: r.date,
          base: "BLENDED" as const,
        })),
      ];
      const read = asked.length === 0 ? [] : await deps.store.ratesOnOrBeforeEach(asked);
      if (read.length !== asked.length) throw new Error("fx-rates: one day of rates per request expected");
      const nbuRead = read.slice(0, open.length);
      const ecbRead = read.slice(open.length, open.length + ecbOpen.length);
      const blendedRead = read.slice(open.length + ecbOpen.length);
      let nextOpen = 0;
      let nextEcb = 0;
      const found = fixed.map((f, at) => {
        if (f !== null || closed[at]) return undefined;
        const i = nextOpen++;
        return choose(
          ecbAt[i] ? (ecbRead[nextEcb++] ?? null) : null,
          nbuRead[i] ?? null,
          blendedRead[i] ?? null,
        );
      });
      return requests.map((r, i) => {
        const fixedRate = fixed[i];
        if (fixedRate) return fixedRate;
        const day = found[i];
        if (!day) return null;
        try {
          return crossRate(r.from, r.to, day.day.date, day.day.source, day.day.rates, day.pivot);
        } catch (error) {
          if (error instanceof RateUnavailableError) return null;
          throw error;
        }
      });
    },
    async convert(amount, to, date) {
      return conversionOf(amount, await rate(amount.currency, to, date), date);
    },
    freshness,
  };
}

/**
 * The official rates as the list totals read them (DAT-01@PoC FR 12; `platform/lists/list-total.ts`): one read
 * for all the rates of a total, each the rate of its date or the nearest earlier one, and null — never a zero
 * rate — when there is none. Errors other than a missing rate reject the call. `covers` — whether a rate is the
 * rate of a dated record's date (weekends); `staleForToday` — whether «today»'s rate is older than 3 calendar days
 * (VAL-04@PoC EC2).
 */
export function officialDatedRates(fx: Pick<FxRates, "rates">): {
  rates(requests: readonly RateRequest[]): Promise<(ExchangeRate | null)[]>;
  covers(rateDate: string, date: string): boolean;
  staleForToday(rateDate: string, today: string): boolean;
} {
  return {
    rates: (requests) => fx.rates(requests),
    covers: rateCoversDate,
    staleForToday: todayRateIsApproximate,
  };
}
