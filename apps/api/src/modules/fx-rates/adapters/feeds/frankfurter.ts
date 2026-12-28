import { Decimal, currencyInfo, isCurrencyCode } from "@willowsum/domain-kernel";
import { z } from "zod";
import {
  createProviderClient,
  createProviderHttp,
  defineProviderPort,
  ProviderError,
  selectImplementation,
  type FetchFn,
  type ProviderClientOptions,
  type ProviderMode,
} from "../../../../platform/adapters/index.ts";
import { BLENDED_SOURCE, ECB_BASE, quotedCurrencyOn, type PivotRate } from "../../domain/index.ts";
import type { BlendedRateFeed } from "../../application/index.ts";
import { createSourceQueue } from "./queue.ts";

/** The third source (VAL-05@accounts FR 6, ARC-05). A read: safe to repeat; only the base and two dates are sent. */
export const BLENDED_RATES_PORT = defineProviderPort("blended-fx-rates", {
  ratesBetween: { idempotent: true, fields: ["base", "from", "to"], path: "rates" },
});

/** The public Frankfurter service; no account or key (docs/ops/integrations.md). */
export const FRANKFURTER_BASE_URL = "https://api.frankfurter.dev/v2";

/** A year of about 200 quotes for every calendar day is 3 to 4.5 MB and takes up to 8 s. */
export const FRANKFURTER_MAX_BYTES = 8 * 1024 * 1024;
export const FRANKFURTER_TIMEOUT_MS = 60_000;

/**
 * Plausibility bounds of «1 EUR = x currency» for the currencies kept: from the Kuwaiti dinar (about 0.25) to the
 * Venezuelan and Turkish units before their redenominations (millions).
 */
export const FRANKFURTER_RATE_MIN = "0.000001";
export const FRANKFURTER_RATE_MAX = "1000000000000";
const RATE_RE = /^\d{1,30}(\.\d{1,30})?([eE][+-]?\d{1,2})?$/;

const ROW = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  base: z.string(),
  quote: z.string().regex(/^[A-Z]{3,5}$/),
  rate: z.object({ numberText: z.string().regex(RATE_RE) }),
});

/**
 * The answer is `[{"date","base":"EUR","quote","rate"}]`, «1 EUR = rate quote». Each rate is read from its text into
 * a Decimal, never a float. Skipped: units the platform does not know, crypto-assets and metals (the market feed's),
 * the euro, a withdrawn currency after its withdrawal, and rows dated before `from` (the source adds the days a
 * currency's latest value comes from). Refused whole: a date after `to`, a (date, currency) twice, another base, a
 * malformed row, a kept rate outside the range, or no kept row.
 */
export function parseFrankfurterRates(text: string, from: string, to: string): PivotRate[] {
  const body: unknown = JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) =>
    key === "rate" && typeof value === "number" && context?.source !== undefined
      ? { numberText: context.source }
      : value,
  );
  const seen = new Set<string>();
  const rates: PivotRate[] = [];
  // Rows are checked one by one: a broken answer stops at its first row, not with an error for each.
  for (const raw of z.array(z.unknown()).parse(body)) {
    const row = ROW.parse(raw);
    if (row.base !== ECB_BASE) throw new Error("A rate of another base");
    if (row.date > to) throw new Error("A rate of a later date than asked");
    const at = `${row.date}|${row.quote}`;
    if (seen.has(at)) throw new Error("A currency listed twice");
    seen.add(at);
    const code = row.quote;
    if (row.date < from || code === ECB_BASE || !isCurrencyCode(code)) continue;
    if (currencyInfo(code).kind !== "fiat" || !quotedCurrencyOn(code, row.date)) continue;
    const rate = new Decimal(row.rate.numberText);
    if (rate.lt(FRANKFURTER_RATE_MIN) || rate.gt(FRANKFURTER_RATE_MAX))
      throw new Error("A rate outside the plausible range");
    rates.push({ currency: code, rate, date: row.date, source: BLENDED_SOURCE, base: ECB_BASE });
  }
  if (rates.length === 0) throw new Error("No known currency in the answer");
  return rates;
}

export interface FrankfurterFeedOptions {
  readonly baseUrl?: string;
  readonly fetch?: FetchFn;
  readonly clock?: ProviderClientOptions["clock"];
  readonly random?: ProviderClientOptions["random"];
}

/** Working implementation: `GET <base>/rates?base=EUR&from=…&to=…`; a failed request is retried by the schedule. */
export function frankfurterRateFeed(options: FrankfurterFeedOptions = {}): BlendedRateFeed {
  const client = createProviderClient({
    provider: "blended-fx-rates:frankfurter",
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.random ? { random: options.random } : {}),
    policy: { timeoutMs: FRANKFURTER_TIMEOUT_MS, retry: { maxAttempts: 1 } },
  });
  const queue = createSourceQueue({ worstCase: 1, ...(options.clock ? { clock: options.clock } : {}) });
  const http = createProviderHttp({
    baseUrl: options.baseUrl ?? FRANKFURTER_BASE_URL,
    client,
    fetch: queue.counted(options.fetch ?? ((request) => globalThis.fetch(request))),
    maxBytes: FRANKFURTER_MAX_BYTES,
  });
  const op = BLENDED_RATES_PORT.operations.ratesBetween;
  return {
    name: "frankfurter",
    async ratesBetween(from, to) {
      for (const date of [from, to])
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("A rates date is YYYY-MM-DD");
      return queue.run(`${from}..${to}`, () =>
        http.getText(op, { base: ECB_BASE, from, to }, (text) => {
          try {
            return parseFrankfurterRates(text, from, to);
          } catch {
            throw new ProviderError("invalid-response", client.provider, op.name);
          }
        }),
      );
    },
  };
}

/** The configured implementation (ARC-05 FR 2): the synthetic mode has no third source and asks for nothing. */
export function blendedRateFeed(mode: ProviderMode): BlendedRateFeed | null {
  return selectImplementation<BlendedRateFeed | null, undefined>(
    mode,
    { test: () => null, live: () => frankfurterRateFeed() },
    () => undefined,
  );
}
