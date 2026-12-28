import { Decimal, isCurrencyCode } from "@willowsum/domain-kernel";
import { z } from "zod";
import {
  createProviderClient,
  createProviderHttp,
  defineProviderPort,
  ProviderError,
  type FetchFn,
  type ProviderClientOptions,
} from "../../../../platform/adapters/index.ts";
import {
  HISTORY_SLACK_DAYS,
  NBU_RANGE_YEARS,
  NBU_SOURCE,
  PIVOT_CURRENCY,
  addDays,
  historyStart,
  type PivotRate,
} from "../../domain/index.ts";
import type { FxRateFeed } from "../../application/index.ts";
import { createSourceQueue } from "./queue.ts";

/**
 * Official rates to the hryvnia (VAL-05 FR 3, ARC-05). A read: safe to repeat. Sends only the date and the
 * answer format, nothing about any space.
 */
export const OFFICIAL_RATES_PORT = defineProviderPort("official-fx-rates", {
  dailyRates: { idempotent: true, fields: ["date", "json"], path: "exchange" },
  ratesBetween: {
    idempotent: true,
    fields: ["start", "end", "sort", "order", "json"],
    path: "exchange_site",
  },
});

/** The public statistics feed of the National Bank of Ukraine; no account or key (docs/ops/integrations.md). */
export const NBU_BASE_URL = "https://bank.gov.ua/NBUStatService/v1/statdirectory";

/**
 * The NBU's range endpoint: every calendar day from `start` to `end` inclusive, all currencies without `valcode`
 * (at most 3 years then). Its answer differs from the daily one: `rate` is per `units`, not per one unit.
 */
export const NBU_RANGE_BASE_URL = "https://bank.gov.ua/NBU_Exchange";
/** Limits of the range request alone (3 years: 12.4 MB, ~57k rows, ~5 s); no HTTP retries, the schedule retries. */
export const NBU_RANGE_MAX_BYTES = 16 * 1024 * 1024;
export const NBU_RANGE_TIMEOUT_MS = 60_000;

export interface NbuFeedOptions {
  readonly baseUrl?: string;
  readonly fetch?: FetchFn;
  readonly clock?: ProviderClientOptions["clock"];
  readonly random?: ProviderClientOptions["random"];
  readonly policy?: ProviderClientOptions["policy"];
  readonly rangeBaseUrl?: string;
  /** Also offers the past (`ratesBetween`); the scheduler turns it on. */
  readonly history?: boolean;
}

/** At most 20 integer digits and 18 decimals: exactly what NUMERIC(38,18) stores, so nothing is rounded or overflows. */
const RATE_RE = /^(0|[1-9]\d{0,19})(\.\d{1,18})?$/;

/**
 * Plausibility bound of an official rate, in UAH for one unit. The NBU list spans about 0.0003 UAH (the cheapest
 * currencies) to about 1.7·10^5 UAH (a troy ounce of gold, XAU). A rate outside 10^-6 … 10^7 is a broken or hostile
 * answer, not a market move (over 300 times below the smallest and 90 times above the largest), so the whole
 * answer is refused and the stored history keeps the last good rates (VAL-05 FR 4).
 */
export const NBU_RATE_MIN = "0.000001";
export const NBU_RATE_MAX = "10000000";
const item = z.object({
  cc: z.string(),
  // A JSON number, kept as its source text (a string rate is not the NBU format and is refused).
  rate: z.object({ numberText: z.string().regex(RATE_RE) }),
  exchangedate: z.string().regex(/^\d{2}\.\d{2}\.\d{4}$/),
});

/**
 * The NBU answers `[{ "cc": "EUR", "rate": 45.0123, "exchangedate": "12.11.2026", … }]`, the rate a JSON number
 * for one unit. A JSON number read by `JSON.parse` is already a float, so the rate is taken from the source text of
 * the answer and becomes a Decimal directly (AGENTS.md «Money»).
 */
export function parseNbuRates(text: string, requestedDate: string): PivotRate[] {
  const body: unknown = JSON.parse(text, (key, value, context?: { source?: string }) =>
    key === "rate" && typeof value === "number" && context?.source !== undefined
      ? { numberText: context.source }
      : value,
  );
  const items = z.array(item).min(1).parse(body);
  const rates: PivotRate[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    // Units the platform does not know (the SDR «XDR») are skipped; the hryvnia is the pivot itself.
    if (!isCurrencyCode(it.cc) || it.cc === PIVOT_CURRENCY) continue;
    const [day, month, year] = it.exchangedate.split(".");
    const date = `${year}-${month}-${day}`;
    // A later date is refused. Requiring exactly the asked date waits for a check of the live feed on a weekend
    // date (security review of PR #120; follow-up for the first deployment).
    if (date > requestedDate) throw new Error("A rate of a later date than asked");
    // Two rates of one currency would make the stored one depend on the order of the answer.
    if (seen.has(it.cc)) throw new Error("A currency listed twice");
    seen.add(it.cc);
    const rate = new Decimal(it.rate.numberText);
    if (rate.lte(0)) throw new Error("A rate is positive");
    if (rate.lt(NBU_RATE_MIN) || rate.gt(NBU_RATE_MAX)) throw new Error("A rate outside the plausible range");
    rates.push({ currency: it.cc, rate, date, source: NBU_SOURCE });
  }
  if (rates.length === 0) throw new Error("No known currency in the answer");
  return rates;
}

const number = z.object({ numberText: z.string().regex(RATE_RE) });
const rangeItem = z.object({
  cc: z.string(),
  rate: number,
  rate_per_unit: number,
  units: z.number().int().positive(),
  exchangedate: z.string().regex(/^\d{2}\.\d{2}\.\d{4}$/),
});

/**
 * The range answer: `[{ "cc": "VND", "rate": 1.7414, "units": 1000, "rate_per_unit": 0.0017414, … }]`. Stored is
 * `rate_per_unit`, taken from its source text; an item whose `rate` is not exactly `rate_per_unit * units` refuses
 * the answer, as do a date outside `from`..`to`, a currency twice on a date, no rate from `lastFrom` on (`to`
 * itself by default: a cut answer would leave today without rates), no rate up to `firstTo` (`to` by default, so
 * any date passes) and the plausibility bounds of the daily answer.
 */
export function parseNbuRange(
  text: string,
  from: string,
  to: string,
  lastFrom: string = to,
  firstTo: string = to,
): PivotRate[] {
  const body: unknown = JSON.parse(text, (key, value, context?: { source?: string }) =>
    (key === "rate" || key === "rate_per_unit") && typeof value === "number" && context?.source !== undefined
      ? { numberText: context.source }
      : value,
  );
  // Rows are checked one by one: a broken answer of up to 16 MiB stops at its first row, not with an error for each.
  const items = z.array(z.unknown()).min(1).parse(body);
  const rates: PivotRate[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const it = rangeItem.parse(raw);
    // Unknown units (the SDR «XDR», «___») are skipped; the hryvnia is the pivot itself.
    if (!isCurrencyCode(it.cc) || it.cc === PIVOT_CURRENCY) continue;
    const [day, month, year] = it.exchangedate.split(".");
    const date = `${year}-${month}-${day}`;
    if (date < from || date > to) throw new Error("A date outside the asked range");
    const key = `${it.cc}|${date}`;
    if (seen.has(key)) throw new Error("A currency listed twice on a date");
    seen.add(key);
    const rate = new Decimal(it.rate_per_unit.numberText);
    if (!rate.times(it.units).equals(new Decimal(it.rate.numberText)))
      throw new Error("The rate per unit does not match the rate");
    if (rate.lt(NBU_RATE_MIN) || rate.gt(NBU_RATE_MAX)) throw new Error("A rate outside the plausible range");
    rates.push({ currency: it.cc, rate, date, source: NBU_SOURCE });
  }
  if (!rates.some((r) => r.date >= lastFrom)) throw new Error("No rate of the last asked date");
  if (!rates.some((r) => r.date <= firstTo)) throw new Error("No rate of the first asked days");
  return rates;
}

/** Working implementation (ARC-05 FR 2): `GET <base>/exchange?date=YYYYMMDD&json=` over the adapter kit. */
export function nbuRateFeed(options: NbuFeedOptions = {}): FxRateFeed {
  const client = createProviderClient({
    provider: "official-fx-rates:nbu",
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.random ? { random: options.random } : {}),
    ...(options.policy ? { policy: options.policy } : {}),
  });
  const queue = createSourceQueue({
    worstCase: client.policy.retry.maxAttempts,
    ...(options.clock ? { clock: options.clock } : {}),
  });
  const http = createProviderHttp({
    baseUrl: options.baseUrl ?? NBU_BASE_URL,
    client,
    fetch: queue.counted(options.fetch ?? ((request) => globalThis.fetch(request))),
  });
  const op = OFFICIAL_RATES_PORT.operations.dailyRates;
  const rangeClient = createProviderClient({
    provider: "official-fx-rates:nbu",
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.random ? { random: options.random } : {}),
    policy: { ...options.policy, timeoutMs: NBU_RANGE_TIMEOUT_MS, retry: { maxAttempts: 1 } },
  });
  const rangeHttp = createProviderHttp({
    baseUrl: options.rangeBaseUrl ?? NBU_RANGE_BASE_URL,
    client: rangeClient,
    fetch: queue.counted(options.fetch ?? ((request) => globalThis.fetch(request))),
    maxBytes: NBU_RANGE_MAX_BYTES,
  });
  const rangeOp = OFFICIAL_RATES_PORT.operations.ratesBetween;
  const compact = (date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("A rates date is YYYY-MM-DD");
    return date.replaceAll("-", "");
  };
  const feed: FxRateFeed = {
    name: "nbu",
    async dailyRates(date) {
      const asked = compact(date);
      // The answer is checked inside the call, so a broken answer counts towards the breaker.
      return queue.run(date, () =>
        http.getText(op, { date: asked, json: "" }, (text) => {
          try {
            return parseNbuRates(text, date);
          } catch {
            throw new ProviderError("invalid-response", client.provider, op.name);
          }
        }),
      );
    },
  };
  if (!options.history) return feed;
  const range = (from: string, to: string, lastFrom: string, firstTo?: string) => {
    const values = { start: compact(from), end: compact(to), sort: "exchangedate", order: "asc", json: "" };
    return queue.run(`${from}..${to}`, () =>
      rangeHttp.getText(rangeOp, values, (text) => {
        try {
          return parseNbuRange(text, from, to, lastFrom, firstTo);
        } catch {
          throw new ProviderError("invalid-response", rangeClient.provider, rangeOp.name);
        }
      }),
    );
  };
  return {
    ...feed,
    async ratesBetween(from, to) {
      const newest = historyStart(to, NBU_RANGE_YEARS);
      return range(from > newest ? from : newest, to, to);
    },
    // A past part may end on a day the NBU set no rate for; today's part may not. It may begin on such a day too,
    // but an answer cut at its start would leave a gap nothing asks for again.
    olderRates: async (from, to) =>
      range(from, to, addDays(to, -HISTORY_SLACK_DAYS), addDays(from, HISTORY_SLACK_DAYS)),
  };
}
