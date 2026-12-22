import {
  InvalidRateError,
  Money,
  convert,
  currencyInfo,
  isCalendarDate,
  type Conversion,
} from "@willowsum/domain-kernel";
import {
  REPORTING_CURRENCY,
  isRestrictedConvertibility,
  rateCoversDate,
  rateIsStale,
  todayRateIsApproximate,
} from "../domain/index.ts";
import type { FxRates } from "./rates.ts";

/**
 * An amount in its original currency and the date whose rate converts it (VAL-04@PoC business rules): a
 * transaction — its own date; a balance — `null`, the date of display («today» of the caller's space, `today(space)`,
 * which the caller passes in `ReportingOptions.today`: ARC-03@PoC FR 7, П-27).
 */
export interface DatedAmount {
  readonly amount: Money;
  /** YYYY-MM-DD, or null for «today». */
  readonly date: string | null;
}

/**
 * One amount as shown in the reporting currency. The original amount is never changed or rounded (FR 1); the value
 * is unrounded (rounding is for display).
 * - `reporting-currency`: already in the reporting currency, nothing converted;
 * - `converted`: `conversion` keeps the rate, its date, its source and the requested date (business rules);
 *   `conversion.approximate` — «приблизно»: for a dated amount, the nearest earlier rate was used (edge case 4),
 *   never for a weekend that takes the previous working day's rate (AC4); for «today», the latest daily rate (FR 3)
 *   is older than 3 calendar days from the space's today (AC5, edge case 2; owner decision 2026-11-13);
 *   `restricted` — a currency with restricted convertibility: «Офіційний курс, ринковий може відрізнятися» (edge case 3);
 * - `rate-unavailable`: no rate on or before the date at all: shown in its own currency with «Курс недоступний»
 *   (edge case 5).
 */
export type ReportedAmount =
  | { readonly kind: "reporting-currency"; readonly original: Money; readonly value: Money }
  | {
      readonly kind: "converted";
      readonly original: Money;
      readonly value: Money;
      readonly conversion: Conversion;
      readonly restricted: boolean;
      /** «Застарілий курс від <conversion.rate.date>» (INV-02@accounts FR 5): more than 3 working days old. */
      readonly rateStale: boolean;
    }
  | { readonly kind: "rate-unavailable"; readonly original: Money };

/** A total in the reporting currency (AC5, edge cases 2, 4, 5). */
export interface ReportedTotal {
  readonly currency: string;
  /** Sum of every amount with a rate (unrounded); null when amounts exist and none has a rate — never 0. */
  readonly total: Money | null;
  /**
   * «приблизно»: some dated amount used the nearest earlier rate, some «today» amount a rate older than 3 calendar
   * days, or some amount has no rate and is left out.
   */
  readonly approximate: boolean;
  /** Dated amounts converted at the nearest earlier rate. */
  readonly nearestRateCount: number;
  /** «Today» amounts converted at a latest rate older than 3 calendar days (edge case 2). */
  readonly staleRateCount: number;
  /** Amounts left out of the total, «Курс недоступний» (the hint names this number). */
  readonly unavailableCount: number;
  /** Some amount is in a currency with restricted convertibility. */
  readonly restricted: boolean;
  /** Each amount, in the order given. */
  readonly items: readonly ReportedAmount[];
}

/**
 * `today` — «сьогодні» of the caller's space (`today(space)`, YYYY-MM-DD), read once by the caller for the whole
 * operation: the date of an amount without one and the day the age of its rate is counted from. Required when any
 * amount has `date: null`; never taken from a clock here (one read per operation, ARC-03 FR 7).
 */
export interface ReportingOptions {
  readonly today?: string;
}

export interface FxReporting {
  /** One amount in the reporting currency (default: the space's, EUR in this release). */
  toReporting(
    amount: DatedAmount,
    reportingCurrency?: string,
    options?: ReportingOptions,
  ): Promise<ReportedAmount>;
  /** Many amounts and their total; all their rates are read in one query. */
  total(
    amounts: readonly DatedAmount[],
    reportingCurrency?: string,
    options?: ReportingOptions,
  ): Promise<ReportedTotal>;
}

/**
 * Conversion into the reporting currency for display and calculation (VAL-04@PoC FR 1–4). Reads only the rate
 * history (`FxRates.rates`): the rate of the date or the nearest earlier one, cross rates through the hryvnia from
 * one date and one source. Nothing is stored or changed: a later call with the date's rate gives the exact value.
 */
export function createFxReportingReader(deps: { fx: Pick<FxRates, "rates"> }): FxReporting {
  const total = async (
    amounts: readonly DatedAmount[],
    reportingCurrency: string = REPORTING_CURRENCY,
    options?: ReportingOptions,
  ): Promise<ReportedTotal> => {
    currencyInfo(reportingCurrency); // an unknown unit is refused (FR 5)
    for (const a of amounts)
      if (a.date !== null && !isCalendarDate(a.date))
        throw new InvalidRateError("The date of an amount is YYYY-MM-DD");
    const today = options?.today;
    if (today !== undefined && !isCalendarDate(today))
      throw new InvalidRateError("The today of the space is YYYY-MM-DD");
    if (today === undefined && amounts.some((a) => a.date === null))
      throw new InvalidRateError("An amount without a date needs the space's today");
    // `today` is defined whenever an amount has no date (checked above).
    const dateOf = (a: DatedAmount): string => a.date ?? today!;
    const requests: { from: string; to: string; date: string }[] = [];
    const index = new Map<string, number>();
    for (const a of amounts) {
      if (a.amount.currency === reportingCurrency) continue;
      const key = `${a.amount.currency}|${dateOf(a)}`;
      if (index.has(key)) continue;
      index.set(key, requests.length);
      requests.push({ from: a.amount.currency, to: reportingCurrency, date: dateOf(a) });
    }
    const rates = requests.length === 0 ? [] : await deps.fx.rates(requests);
    if (rates.length !== requests.length) throw new Error("fx-rates: one rate per request expected");

    let sum = Money.zero(reportingCurrency);
    let counted = 0;
    let nearestRateCount = 0;
    let staleRateCount = 0;
    let unavailableCount = 0;
    let restricted = false;
    const items = amounts.map((a): ReportedAmount => {
      if (a.amount.currency === reportingCurrency) {
        sum = sum.plus(a.amount);
        counted += 1;
        return { kind: "reporting-currency", original: a.amount, value: a.amount };
      }
      const date = dateOf(a);
      const rate = rates[index.get(`${a.amount.currency}|${date}`)!] ?? null;
      if (rate === null) {
        unavailableCount += 1;
        return { kind: "rate-unavailable", original: a.amount };
      }
      // `convert` refuses a rate from after `date`.
      const exact = convert(a.amount, rate, date);
      // A dated amount: the rate of its date (a weekend takes Friday's). «Today»: the latest rate, «приблизно»
      // only when it is older than 3 calendar days (`date` is then the space's today).
      const stale = a.date === null && todayRateIsApproximate(rate.date, date);
      const nearest = a.date !== null && !rateCoversDate(rate.date, date);
      const approximate = stale || nearest;
      const conversion: Conversion = { ...exact, approximate };
      const isRestricted =
        isRestrictedConvertibility(a.amount.currency) || isRestrictedConvertibility(reportingCurrency);
      sum = sum.plus(conversion.to);
      counted += 1;
      if (nearest) nearestRateCount += 1;
      if (stale) staleRateCount += 1;
      if (isRestricted) restricted = true;
      return {
        kind: "converted",
        original: a.amount,
        value: conversion.to,
        conversion,
        restricted: isRestricted,
        rateStale: rateIsStale(rate.date, date),
      };
    });
    return {
      currency: reportingCurrency,
      total: unavailableCount > 0 && counted === 0 ? null : sum,
      approximate: nearestRateCount > 0 || staleRateCount > 0 || unavailableCount > 0,
      nearestRateCount,
      staleRateCount,
      unavailableCount,
      restricted,
      items,
    };
  };
  return {
    async toReporting(amount, reportingCurrency, options) {
      return (await total([amount], reportingCurrency, options)).items[0]!;
    },
    total,
  };
}
