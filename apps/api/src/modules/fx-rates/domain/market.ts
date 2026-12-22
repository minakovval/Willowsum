import { Decimal, currencyInfo, isCalendarDate, isCurrencyCode } from "@willowsum/domain-kernel";

/**
 * The market price feed of INV-02@accounts (FR 1, 7, 10): daily closing prices of instruments and the rates of
 * crypto-assets and precious metals from one source. ARC-01 puts these into `market-data` from the release
 * `family`; in `accounts` they live here, beside the currency rates.
 */
export type InstrumentKind = "stock" | "etf" | "fund" | "crypto" | "metal";

export interface Instrument {
  readonly kind: InstrumentKind;
  /** A ticker of the source, or the currency code of a crypto-asset or a metal. */
  readonly symbol: string;
}

/** One close: what one unit cost in `currency` (fiat) at the end of `date`, published by `source`. */
export interface MarketPrice extends Instrument {
  readonly price: Decimal;
  readonly currency: string;
  readonly date: string;
  readonly source: string;
}

/** A crypto-asset or a metal, when the code is one (its value in money comes from this feed); else null. */
export function marketInstrumentOf(code: string): Instrument | null {
  if (!isCurrencyCode(code)) return null;
  const { kind } = currencyInfo(code);
  return kind === "crypto" || kind === "metal" ? { kind, symbol: code } : null;
}

/**
 * What the daily update asks for: every crypto-asset and metal the platform knows. No securities: the platform has
 * no positions or instrument directory yet (`holdings`, release `family`), which will add the held instruments.
 */
export const TRACKED_MARKET_INSTRUMENTS: readonly Instrument[] = Object.freeze(
  ["BTC", "ETH", "USDT", "USDC", "SOL", "XAU", "XAG", "XPT", "XPD"].map((code) =>
    Object.freeze(marketInstrumentOf(code)!),
  ),
);

/**
 * A confirmed licence permission for commercial use of one source (FR 7). The record is this list in the
 * repository, so it is reviewed like any change; no environment setting can stand in for it.
 */
export interface LicenceConfirmation {
  /** The source's technical name: what its prices are stored with. */
  readonly source: string;
  readonly confirmedOn: string;
  /** Where the permission is written down. */
  readonly reference: string;
}

/** Empty: no provider is chosen (Q-116), so no permission is confirmed. */
export const LICENCE_CONFIRMATIONS: readonly LicenceConfirmation[] = Object.freeze([]);

/** Why the feed does not run. */
export type MarketFeedBlock = "off" | "no-provider" | "no-licence";

/**
 * The gate of the feed (FR 7, FR 10, AC3, edge case 2): it runs only when switched on, a source exists and — in a
 * deployed environment — the source has a recorded licence confirmation. Null: it may run.
 */
export function marketFeedBlock(state: {
  readonly enabled: boolean;
  readonly deployed: boolean;
  readonly source: string | null;
  readonly confirmations?: readonly LicenceConfirmation[];
}): MarketFeedBlock | null {
  if (!state.enabled) return "off";
  if (state.source === null) return "no-provider";
  const confirmations = state.confirmations ?? LICENCE_CONFIRMATIONS;
  if (state.deployed && !confirmations.some((c) => c.source === state.source)) return "no-licence";
  return null;
}

/** The last finished day at `ms` (FR 8, «після закриття торгового дня»): yesterday in UTC, closed everywhere. */
export function closingDate(ms: number): string {
  return new Date(ms - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const SYMBOL_RE = /^[A-Z0-9][A-Z0-9.:-]{0,31}$/;
/** The plausible range of a close (as the NBU feed has one): outside it a total could overflow or round to zero. */
const PRICE_MIN = new Decimal("1e-9");
const PRICE_MAX = new Decimal("1e9");
const PRICE_SCALE = 18;

/**
 * Checks an answer of the source before anything is stored: every price is positive and fits the history, in a
 * fiat currency, of an asked instrument and of a finished day, under the source's own name. One bad price refuses
 * the whole answer; so does an empty one.
 */
export function checkMarketPrices(
  prices: readonly MarketPrice[],
  asked: { readonly date: string; readonly source: string; readonly instruments: readonly Instrument[] },
): void {
  if (prices.length === 0) throw new Error("The feed returned no prices");
  const key = (i: Instrument) => `${i.kind}|${i.symbol}`;
  const wanted = new Set(asked.instruments.map(key));
  const seen = new Set<string>();
  for (const p of prices) {
    if (!wanted.has(key(p)) || !SYMBOL_RE.test(p.symbol)) throw new Error("A price that was not asked for");
    if (seen.has(key(p))) throw new Error("A price is repeated");
    seen.add(key(p));
    if (
      !p.price.isFinite() ||
      p.price.lt(PRICE_MIN) ||
      p.price.gt(PRICE_MAX) ||
      p.price.decimalPlaces() > PRICE_SCALE
    )
      throw new Error("A price out of range");
    if (!isCurrencyCode(p.currency) || currencyInfo(p.currency).kind !== "fiat")
      throw new Error("A price needs a fiat currency");
    if (!isCalendarDate(p.date) || p.date > asked.date) throw new Error("A price of an unfinished day");
    if (p.source !== asked.source) throw new Error("A price of another source");
  }
}
