/**
 * The limits of ENG-12@engine FR 10, as pure functions. Balance rate: files «Перевірено» among the files of a known
 * format whose truth has balances. Profile accuracy: held-out files where the correct reading stood first. Rates are
 * counts, compared as integers, never as floats. A rate an engine does not report on every file is not measured (null):
 * leaving a file out would raise it.
 */
import type { Group } from "./marks.ts";

export interface Rate {
  readonly part: number;
  readonly whole: number;
}
export interface Rates {
  readonly balance: Rate | null;
  readonly profile: Rate | null;
}
export interface RatedFile {
  readonly group: Group;
  /** The truth has a balance. */
  readonly balances: boolean;
  readonly verified: boolean;
  readonly knownFormat: boolean | null;
  readonly profileFirst: boolean | null;
}

/** Per cent, at least. */
export const LIMITS = { balance: 97, profile: 93 } as const;
/** «From-imports» stops a change but enters no share (FR 1); the old held-out and real files are indicators only. */
const BALANCE_GROUPS: ReadonlySet<Group> = new Set(["working", "new-held-out"]);
const PROFILE_GROUP: Group = "new-held-out";
const RATES = [
  ["balance", "balance reconciled"],
  ["profile", "profile first"],
] as const;

export function balanceRate(files: readonly RatedFile[]): Rate | null {
  const withBalances = files.filter((f) => f.balances);
  if (withBalances.some((f) => f.knownFormat === null)) return null;
  const known = withBalances.filter((f) => f.knownFormat);
  return { part: known.filter((f) => f.verified).length, whole: known.length };
}

export function profileRate(files: readonly RatedFile[]): Rate | null {
  if (files.some((f) => f.profileFirst === null)) return null;
  return { part: files.filter((f) => f.profileFirst).length, whole: files.length };
}

/** The rates the limits are about. With no file to go by, whether the engine reports is not known either. */
export function ratesOf(files: readonly RatedFile[]): Rates {
  const measured = (list: readonly RatedFile[], rate: typeof balanceRate): Rate | null =>
    list.length === 0 ? null : rate(list);
  return {
    balance: measured(
      files.filter((f) => BALANCE_GROUPS.has(f.group)),
      balanceRate,
    ),
    profile: measured(
      files.filter((f) => f.group === PROFILE_GROUP),
      profileRate,
    ),
  };
}

export const meets = ({ part, whole }: Rate, percent: number): boolean =>
  whole > 0 && 100 * part >= percent * whole;

/** Lower than the baseline, or measured there and no longer. */
export function fell(base: Rate | null, now: Rate | null): boolean {
  if (base === null || base.whole === 0) return false;
  return now === null || now.whole === 0 || now.part * base.whole < base.part * now.whole;
}

/** Cut, not rounded, so a rate under a limit never reads as the limit. */
export function rateText(rate: Rate | null): string {
  if (rate === null) return "«не міряється»";
  if (rate.whole === 0) return "немає файлів";
  const tenths = Math.floor((1000 * rate.part) / rate.whole);
  return `${Math.floor(tenths / 10)},${tenths % 10} % (${rate.part}/${rate.whole})`;
}

export const fallenRates = (base: Rates, now: Rates): string[] =>
  RATES.filter(([key]) => fell(base[key], now[key])).map(
    ([key, label]) => `${label} fell: ${rateText(base[key])} → ${rateText(now[key])}`,
  );

/**
 * What a switched-on engine must meet and does not: both rates, and no silent error in money or facts on a file of the
 * named groups («working», «from-imports»). Not measured is not passed.
 */
export function absoluteMisses(
  rates: Rates,
  files: Readonly<Record<string, { readonly silent: Readonly<Partial<Record<string, number>>> }>>,
): string[] {
  const low = RATES.filter(([key]) => rates[key] === null || !meets(rates[key], LIMITS[key])).map(
    ([key, label]) => `${label} ${rateText(rates[key])}, at least ${LIMITS[key]} % wanted`,
  );
  const silent = Object.entries(files)
    .filter(([, f]) => Object.keys(f.silent).length > 0)
    .map(
      ([file, f]) =>
        `${file}: silent error in money or facts: ${Object.entries(f.silent)
          .map(([kind, n]) => `${kind} ${n}`)
          .join(", ")}`,
    );
  return [...low, ...silent];
}
