import { Money, convert, type ExchangeRate } from "@willowsum/domain-kernel";
import type { AmountGroup } from "./list-engine.ts";

/**
 * The totals row of a list in several currencies (DAT-01@PoC FR 12, AC2–AC6, edge cases 2–5; DAT-01@accounts FR 13,
 * FR 14, EC5). Amounts in other currencies are converted into the reporting currency at the free official reference
 * rate (PoC v2: the ECB's for the major currencies, crossed through the euro, the NBU's for the hryvnia — fx-rates
 * picks the source), never at the bank's actual rate or one the user typed: a transaction at the rate of its own
 * date, a value or balance at today's rate. A value or balance whose latest rate is older than 3 calendar days from
 * «сьогодні» of the space (the caller's `today`, П-27) makes the total «приблизно» (owner decision 2026-11-13;
 * VAL-04@PoC edge case 2; DAT-01@accounts FR 14). With
 * no rate on a transaction's date the latest earlier rate is used, and the total is «приблизно» with the number of
 * such transactions; once the rate of that date exists
 * the same call gives the exact total. A record whose currency has no rate on or before its date at all is left
 * out (owner decision 2026-11-12): the total is the partial sum of the rest, marked «без N записів: немає курсу»;
 * such a record never counts as 0 and is never converted at a later date's rate. With no rate for any record there
 * is no total, only the marker. All the rates of one total are read at once (one query in fx-rates).
 */

/** One rate the total needs: `from` → `to` on `date` (YYYY-MM-DD). */
export interface DatedRateRequest {
  readonly from: string;
  readonly to: string;
  readonly date: string;
}

/**
 * Official dated rates, as the fx-rates module reads them (`officialDatedRates`): for each request the rate of
 * its date or the nearest earlier one, or null when there is none, in the order of the requests, in one read. The
 * caller wires it; the engine never calls a provider. A failure rejects: it is never shown as «немає курсу».
 */
export interface DatedRates {
  rates(requests: readonly DatedRateRequest[]): Promise<readonly (ExchangeRate | null)[]>;
  /** Whether a rate of `rateDate` is the rate of `date` (fx-rates' rule: a weekend takes the previous working day's rate). */
  covers(rateDate: string, date: string): boolean;
  /** Whether «today»'s value at a rate of `rateDate` is «приблизно» (fx-rates' rule: older than 3 calendar days). */
  staleForToday(rateDate: string, today: string): boolean;
}

export interface ListTotal {
  /** Matching records within the caller's permissions. */
  readonly count: number;
  /**
   * The total in the reporting currency (unrounded: rounding is for display). Without the records counted in
   * `noRateCount` (a partial total); null only when no record has a rate.
   */
  readonly total: Money | null;
  /** Some amount was in another currency: the row shows the hint «конвертовано». */
  readonly converted: boolean;
  /**
   * «приблизно»: some transaction was converted at the nearest earlier rate, or some value or balance at a rate
   * older than 3 calendar days.
   */
  readonly approximate: boolean;
  /** How many transactions were converted at the nearest earlier rate («N транзакцій за найближчим курсом»). */
  readonly nearestRateCount: number;
  /** How many values or balances (no date) were converted at a latest rate older than 3 calendar days. */
  readonly staleRateCount: number;
  /**
   * The sources of the rates the total used (`NBU`, `ECB`, `EU` for a fixed conversion), sorted, each once: the hint
   * «конвертовано» names them (DAT-01@accounts FR 13). Empty when nothing was converted.
   */
  readonly rateSources: readonly string[];
  /** Some records are left out of the total: the marker «без N записів: немає курсу». */
  readonly partial: boolean;
  /** How many records have no rate on or before their date at all (N of the marker). */
  readonly noRateCount: number;
}

export interface ListTotals {
  /**
   * `options.today` — «сьогодні» of the caller's space (YYYY-MM-DD, household's `today(space)`, П-27): the date of the
   * records without one and the day the 3-calendar-day age of their rate is counted from. Required (ARC-03@PoC FR 7):
   * the list never falls back to a date of its own zone.
   */
  total(
    groups: readonly AmountGroup[],
    reportingCurrency: string,
    options: { readonly today: string },
  ): Promise<ListTotal>;
  /** Each record on its own, in the order given; all the rates of the call are read at once (one query in fx-rates). */
  each(
    records: readonly ListRecord[],
    reportingCurrency: string,
    options: { readonly today: string },
  ): Promise<readonly ListRecordConversion[]>;
}

/**
 * One record converted on its own (FIN-03 FR 13, the per-row amount of the table under «Сума»): the same source, rule
 * and rounding as the totals — a record of its date's official rate (the nearest earlier one when that date has none),
 * the exact decimal, never rounded here (rounding is for display, half to even). With no rate on or before the date
 * `amount` is null and `unavailable` says why: never 0, never a later date's rate, never a throw.
 */
export interface ListRecordConversion {
  /** In the reporting currency; null — `unavailable`. */
  readonly amount: Money | null;
  /** The record was in another currency. */
  readonly converted: boolean;
  /** Converted at the nearest earlier rate (the date had none), a weekend at the previous working day's rate excepted. */
  readonly approximate: boolean;
  /** The rate's source (`NBU`, `ECB`, `EU`) and date; null when nothing was converted or there is no rate. */
  readonly rate: { readonly source: string; readonly date: string } | null;
  readonly unavailable: "no-rate" | null;
}

/** A record to convert: `date` null — «сьогодні» of the caller's space. */
export interface ListRecord {
  readonly amount: Money;
  readonly date: string | null;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function createListTotals(deps: {
  rates: DatedRates;
  /** Not read any more: «сьогодні» comes from the caller (`options.today`); kept so existing wirings compile. */
  now?: () => number;
}): ListTotals {
  return {
    async each(records, reportingCurrency, options) {
      const today = options.today;
      if (!ISO_DATE_RE.test(today)) throw new Error("list totals: today must be YYYY-MM-DD");
      const requests: DatedRateRequest[] = [];
      const index = new Map<string, number>();
      for (const record of records) {
        const currency = record.amount.currency;
        if (currency === reportingCurrency) continue;
        const key = `${currency}|${record.date ?? today}`;
        if (index.has(key)) continue;
        index.set(key, requests.length);
        requests.push({ from: currency, to: reportingCurrency, date: record.date ?? today });
      }
      const rates = requests.length === 0 ? [] : await deps.rates.rates(requests);
      if (rates.length !== requests.length) throw new Error("list totals: one rate per request expected");
      return records.map((record): ListRecordConversion => {
        if (record.amount.currency === reportingCurrency)
          return {
            amount: record.amount,
            converted: false,
            approximate: false,
            rate: null,
            unavailable: null,
          };
        const date = record.date ?? today;
        const rate = rates[index.get(`${record.amount.currency}|${date}`)!] ?? null;
        if (rate === null)
          return { amount: null, converted: true, approximate: false, rate: null, unavailable: "no-rate" };
        const conversion = convert(record.amount, rate, date);
        const approximate =
          record.date !== null
            ? !deps.rates.covers(conversion.rateDate, record.date)
            : deps.rates.staleForToday(conversion.rateDate, today);
        return {
          amount: conversion.to,
          converted: true,
          approximate,
          rate: { source: conversion.source, date: conversion.rateDate },
          unavailable: null,
        };
      });
    },
    async total(groups, reportingCurrency, options) {
      const today = options.today;
      if (!ISO_DATE_RE.test(today)) throw new Error("list totals: today must be YYYY-MM-DD");
      const dateOf = (group: AmountGroup): string => group.date ?? today;
      // Every distinct (currency, date) the total needs, read in one call.
      const requests: DatedRateRequest[] = [];
      const index = new Map<string, number>();
      for (const group of groups) {
        if (group.currency === reportingCurrency) continue;
        const key = `${group.currency}|${dateOf(group)}`;
        if (index.has(key)) continue;
        index.set(key, requests.length);
        requests.push({ from: group.currency, to: reportingCurrency, date: dateOf(group) });
      }
      const rates = requests.length === 0 ? [] : await deps.rates.rates(requests);
      if (rates.length !== requests.length) throw new Error("list totals: one rate per request expected");

      let total = Money.zero(reportingCurrency);
      let counted = 0;
      let converted = false;
      let nearestRateCount = 0;
      let staleRateCount = 0;
      let noRateCount = 0;
      const sources = new Set<string>();
      for (const group of groups) {
        if (group.currency === reportingCurrency) {
          total = total.plus(group.sum);
          counted += group.count;
          continue;
        }
        converted = true;
        const date = dateOf(group);
        const rate = rates[index.get(`${group.currency}|${date}`)!] ?? null;
        if (rate === null) {
          noRateCount += group.count;
          continue;
        }
        // `convert` refuses a rate dated after `date`: never a later date's rate.
        const conversion = convert(group.sum, rate, date);
        total = total.plus(conversion.to);
        counted += group.count;
        sources.add(conversion.source);
        // Only dated records count as «за найближчим курсом»; a weekend that takes the previous working day's rate
        // is the rate of that date (same rule as fx-rates). Today's values use the latest official rate and are
        // «приблизно» only when it is older than 3 calendar days.
        if (group.date !== null) {
          if (!deps.rates.covers(conversion.rateDate, group.date)) nearestRateCount += group.count;
        } else if (deps.rates.staleForToday(conversion.rateDate, today)) staleRateCount += group.count;
      }
      return {
        count: groups.reduce((n, g) => n + g.count, 0),
        total: noRateCount > 0 && counted === 0 ? null : total,
        converted,
        approximate: nearestRateCount > 0 || staleRateCount > 0,
        nearestRateCount,
        staleRateCount,
        rateSources: [...sources].sort(),
        partial: noRateCount > 0,
        noRateCount,
      };
    },
  };
}
