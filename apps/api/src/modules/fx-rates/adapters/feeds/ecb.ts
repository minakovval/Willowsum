import { Decimal, isCurrencyCode } from "@willowsum/domain-kernel";
import {
  createProviderClient,
  createProviderHttp,
  defineProviderPort,
  ProviderError,
  type FetchFn,
  type ProviderClientOptions,
} from "../../../../platform/adapters/index.ts";
import { ECB_BASE, ECB_SOURCE, type PivotRate } from "../../domain/index.ts";
import type { FxRateFeed } from "../../application/index.ts";
import { createSourceQueue } from "./queue.ts";

/**
 * The ECB euro foreign exchange reference rates (VAL-05@accounts FR 3, ARC-05). A read: safe to repeat. Nothing is
 * sent but the request itself: the file has no parameters and nothing about any space.
 */
export const ECB_RATES_PORT = defineProviderPort("ecb-fx-rates", {
  dailyRates: { idempotent: true, fields: [], path: "eurofxref-daily.xml" },
  ratesBetween: { idempotent: true, fields: [], path: "eurofxref-hist.xml" },
});

/** The public reference-rate file of the European Central Bank; no account or key (docs/ops/integrations.md). */
export const ECB_BASE_URL = "https://www.ecb.europa.eu/stats/eurofxref";

export interface EcbFeedOptions {
  readonly baseUrl?: string;
  readonly fetch?: FetchFn;
  readonly clock?: ProviderClientOptions["clock"];
  readonly random?: ProviderClientOptions["random"];
  readonly policy?: ProviderClientOptions["policy"];
  /** Also offers the past (`ratesBetween`); the scheduler turns it on. */
  readonly history?: boolean;
}

/**
 * Limits of the history file alone (8.3 MB in 2026, all days since 1999): a larger answer and a longer wait than
 * the daily file's, and no HTTP retries — a failed load is retried by the schedule, for today only.
 */
export const ECB_HISTORY_MAX_BYTES = 16 * 1024 * 1024;
export const ECB_HISTORY_TIMEOUT_MS = 60_000;

/** Plausibility bound of «1 EUR = x currency»: the file spans about 0.7 to 30 000 (an inverted bound check). */
export const ECB_RATE_MIN = "0.0001";
export const ECB_RATE_MAX = "1000000";
const RATE_RE = /^(0|[1-9]\d{0,9})(\.\d{1,12})?$/;

/**
 * The ECB file is `<Cube time="2026-11-12"><Cube currency="USD" rate="1.0850"/>…` — «1 EUR = rate currency». Each
 * rate is read from its text into a Decimal (never a float) and kept exactly as published, «1 EUR = rate currency»
 * (security review of #1119: an inverted rate rounded at 18 decimals is not the published one and flips exact
 * halves at display); `crossRate` divides once, at the pair. The file is read as text with fixed patterns, never
 * by an XML parser: no DTD, entity or external reference is resolved. The answer is refused whole when its date is
 * later than asked, a currency repeats, or a rate is not a plain positive number in range.
 */
export function parseEcbRates(text: string, requestedDate: string): PivotRate[] {
  const day = /<Cube\s+time=["'](\d{4}-\d{2}-\d{2})["']\s*>/.exec(text);
  if (!day) throw new Error("No date in the answer");
  const date = day[1]!;
  if (date > requestedDate) throw new Error("A rate of a later date than asked");
  return ratesOfDay(text, date);
}

/** The rates of one `<Cube time>` block (`text` holds that day only). */
function ratesOfDay(text: string, date: string): PivotRate[] {
  const rates: PivotRate[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/<Cube\s+currency=["']([A-Z]{3})["']\s+rate=["']([^"']*)["']\s*\/>/g)) {
    const code = m[1]!;
    // Units the platform does not know are skipped; the euro itself is the base.
    if (!isCurrencyCode(code) || code === ECB_BASE) continue;
    if (seen.has(code)) throw new Error("A currency listed twice");
    seen.add(code);
    if (!RATE_RE.test(m[2]!)) throw new Error("A rate is not a plain number");
    const perEuro = new Decimal(m[2]!);
    if (perEuro.lte(0)) throw new Error("A rate is positive");
    if (perEuro.lt(ECB_RATE_MIN) || perEuro.gt(ECB_RATE_MAX))
      throw new Error("A rate outside the plausible range");
    rates.push({ currency: code, rate: perEuro, date, source: ECB_SOURCE, base: ECB_BASE });
  }
  if (rates.length === 0) throw new Error("No known currency in the answer");
  return rates;
}

/**
 * The history file has the same `<Cube time>` blocks, one per working day. Kept are the days from `from` to `to`
 * and always the latest day up to `to` (the one the daily file would give: a range of a weekend has no day of its
 * own). Other days are not read. The answer is refused whole as the daily one is, or when a day comes twice.
 */
export function parseEcbHistory(text: string, from: string, to: string): PivotRate[] {
  const days = [...text.matchAll(/<Cube\s+time=["'](\d{4}-\d{2}-\d{2})["']\s*>/g)].map((m, i, all) => ({
    date: m[1]!,
    start: m.index,
    end: all[i + 1]?.index ?? text.length,
  }));
  const latest = days.reduce((max, d) => (d.date <= to && d.date > max ? d.date : max), "");
  if (latest === "") throw new Error("No day up to the asked date in the answer");
  const seen = new Set<string>();
  return days
    .filter((d) => d.date <= to && (d.date >= from || d.date === latest))
    .flatMap((d) => {
      if (seen.has(d.date)) throw new Error("A day listed twice");
      seen.add(d.date);
      return ratesOfDay(text.slice(d.start, d.end), d.date);
    });
}

/** Working implementation: `GET <base>/eurofxref-daily.xml` over the adapter kit. */
export function ecbRateFeed(options: EcbFeedOptions = {}): FxRateFeed {
  const client = createProviderClient({
    provider: "ecb-fx-rates:ecb",
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.random ? { random: options.random } : {}),
    ...(options.policy ? { policy: options.policy } : {}),
  });
  const queue = createSourceQueue({
    worstCase: client.policy.retry.maxAttempts,
    ...(options.clock ? { clock: options.clock } : {}),
  });
  const http = createProviderHttp({
    baseUrl: options.baseUrl ?? ECB_BASE_URL,
    client,
    fetch: queue.counted(options.fetch ?? ((request) => globalThis.fetch(request))),
  });
  const op = ECB_RATES_PORT.operations.dailyRates;
  const historyClient = createProviderClient({
    provider: "ecb-fx-rates:ecb",
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.random ? { random: options.random } : {}),
    policy: { ...options.policy, timeoutMs: ECB_HISTORY_TIMEOUT_MS, retry: { maxAttempts: 1 } },
  });
  const historyHttp = createProviderHttp({
    baseUrl: options.baseUrl ?? ECB_BASE_URL,
    client: historyClient,
    fetch: queue.counted(options.fetch ?? ((request) => globalThis.fetch(request))),
    maxBytes: ECB_HISTORY_MAX_BYTES,
  });
  const historyOp = ECB_RATES_PORT.operations.ratesBetween;
  const asDate = (date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("A rates date is YYYY-MM-DD");
    return date;
  };
  const feed: FxRateFeed = {
    name: "ecb",
    async dailyRates(date) {
      asDate(date);
      return queue.run(date, () =>
        http.getText(op, {}, (text) => {
          try {
            return parseEcbRates(text, date);
          } catch {
            throw new ProviderError("invalid-response", client.provider, op.name);
          }
        }),
      );
    },
  };
  if (!options.history) return feed;
  return {
    ...feed,
    async ratesBetween(from, to) {
      asDate(from);
      asDate(to);
      return queue.run(`${from}..${to}`, () =>
        historyHttp.getText(historyOp, {}, (text) => {
          try {
            return parseEcbHistory(text, from, to);
          } catch {
            throw new ProviderError("invalid-response", historyClient.provider, historyOp.name);
          }
        }),
      );
    },
  };
}
