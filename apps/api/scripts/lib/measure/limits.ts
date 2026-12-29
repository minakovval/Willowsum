/**
 * The limits of ENG-12@engine FR 10 and FR 14, as pure functions. Balance rate: files «Перевірено» among the files of a known
 * format whose truth has balances. Profile accuracy: held-out files where the correct reading stood first. Rates are
 * counts, compared as integers, never as floats. Neither is the engine's word: the known format is the file's mark, and
 * the measure compares the first offered reading with the truth. An engine that offers no readings on some file has no
 * profile rate (null): leaving a file out would raise it. Against the baseline a rate is compared over the files of both
 * sets only (`fallenRates`).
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
  /** Every balance check that could be made agrees, «Перевірено» or not; no limit is on this share. */
  readonly agrees?: boolean;
  /** From the file's mark, never from the engine. */
  readonly knownFormat: boolean;
  readonly profileFirst: boolean | null;
}

/** The control group's own rates, and a digest of all its files and truths at once: no file of it can be named (FR 2). */
export interface ControlRates {
  readonly composition: string;
  readonly balance: Rate;
  readonly profile: Rate | null;
}
/** What of a baseline, or of a report in its shape, the rates are compared by. */
export interface Compared {
  /** `verified` is there for a file in the balance rate that may be named. */
  readonly files: Readonly<Record<string, { readonly verified?: boolean }>>;
  readonly control?: ControlRates;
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

const withBalances = (files: readonly RatedFile[], passes: (f: RatedFile) => boolean): Rate => {
  const known = files.filter((f) => f.balances && f.knownFormat);
  return { part: known.filter(passes).length, whole: known.length };
};

export const balanceRate = (files: readonly RatedFile[]): Rate => withBalances(files, (f) => f.verified);
/** Over the same files as `balanceRate`; it is not that rate and has no limit of FR 10. */
export const agreeRate = (files: readonly RatedFile[]): Rate => withBalances(files, (f) => f.agrees === true);

export function profileRate(files: readonly RatedFile[]): Rate | null {
  if (files.some((f) => f.profileFirst === null)) return null;
  return { part: files.filter((f) => f.profileFirst).length, whole: files.length };
}

/** Of the files the balance rate is about. */
export const agreeRateOf = (files: readonly RatedFile[]): Rate =>
  agreeRate(files.filter((f) => BALANCE_GROUPS.has(f.group)));

export const controlOf = (files: readonly RatedFile[], composition: string): ControlRates => {
  const control = files.filter((f) => f.group === PROFILE_GROUP);
  return { composition, balance: balanceRate(control), profile: profileRate(control) };
};

/** The rates the limits are about. With no file to go by, whether the engine reports is not known either. */
export function ratesOf(files: readonly RatedFile[]): Rates {
  const measured = (list: readonly RatedFile[], rate: typeof profileRate): Rate | null =>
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

const fallLine = (label: string, base: Rate | null, now: Rate | null): string[] =>
  fell(base, now) ? [`${label} fell: ${rateText(base)} → ${rateText(now)}`] : [];

/**
 * The rates that fell, over the files of both sets: the named files by name, so neither an added nor a removed file
 * changes the result; the control group as a whole, and only while it is the very same files.
 */
export function fallenRates(base: Compared, now: Compared): string[] {
  const names = Object.keys(now.files).filter(
    (name) => now.files[name]!.verified !== undefined && base.files[name]?.verified !== undefined,
  );
  const same = base.control !== undefined && base.control.composition === now.control?.composition;
  const balance = ({ files, control }: Compared): Rate => ({
    part: names.filter((n) => files[n]!.verified).length + (same ? control!.balance.part : 0),
    whole: names.length + (same ? control!.balance.whole : 0),
  });
  // A rate the engine stopped reporting is a fall whatever the files are.
  const silenced = now.control !== undefined && now.control.profile === null;
  const profile =
    same || silenced ? fallLine(RATES[1][1], base.control?.profile ?? null, now.control!.profile) : [];
  return [...fallLine(RATES[0][1], balance(base), balance(now)), ...profile];
}

/** Said aloud when the control group is not the baseline's: its rates are then compared with nothing. */
export function controlChanged(base: Compared, now: Compared): string[] {
  const was = base.control;
  const is = now.control;
  if (was === undefined || was.composition === is?.composition) return [];
  const of = ([key, label]: (typeof RATES)[number]): string =>
    `${label} ${rateText(was[key])} → ${is === undefined ? "немає файлів" : rateText(is[key])}`;
  return [
    `group ${PROFILE_GROUP}: composition changed, its rates are not compared: ${RATES.map(of).join(", ")}`,
  ];
}

/** Both rates, for an engine with no other kept as its fallback (FR 14). Not measured is not passed. */
export const rateMisses = (rates: Rates): string[] =>
  RATES.filter(([key]) => rates[key] === null || !meets(rates[key], LIMITS[key])).map(
    ([key, label]) => `${label} ${rateText(rates[key])}, at least ${LIMITS[key]} % wanted`,
  );

/** The silent errors in money or facts on the files of the named groups («working», «from-imports»): FR 10. */
export const silentMisses = (
  files: Readonly<Record<string, { readonly silent: Readonly<Partial<Record<string, number>>> }>>,
): string[] =>
  Object.entries(files)
    .filter(([, f]) => Object.keys(f.silent).length > 0)
    .map(
      ([file, f]) =>
        `${file}: silent error in money or facts: ${Object.entries(f.silent)
          .map(([kind, n]) => `${kind} ${n}`)
          .join(", ")}`,
    );
