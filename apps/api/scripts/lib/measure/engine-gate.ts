/**
 * Every engine of the registry through one measure (ENG-12@engine FR 10, FR 14): each has its section of the baseline,
 * with the ratchet of `gate.ts`, and its rates must not fall over the files of both sets. Today's section is the top of the file, the others are
 * under `engines`, by the engine's name. Messages about another engine than today's start with its name.
 */
import type { Registry } from "./engines.ts";
import { baselineOf, gate, refusals, type Baseline, type Verdict } from "./gate.ts";
import {
  agreeRate,
  balanceRate,
  controlChanged,
  fallenRates,
  profileRate,
  rateMisses,
  rateText,
  silentMisses,
} from "./limits.ts";
import { NAMED_GROUPS } from "./marks.ts";
import type { Engine } from "./reading.ts";
import { runCorpus, type Ending, type FileResult, type RunReport } from "./run.ts";

export interface BaselineFile extends Baseline {
  readonly engines?: Readonly<Record<string, Baseline>>;
}
export type Reports = Readonly<Record<string, RunReport>>;

export const enginesOf = ({ today, next }: Registry): Engine[] => (next === null ? [today] : [today, next]);

export async function measureEngines(
  dir: string,
  registry: Registry,
  options: { readonly variants?: boolean } = {},
): Promise<Reports> {
  const out: Record<string, RunReport> = {};
  for (const engine of enginesOf(registry)) {
    if (out[engine.name]) throw new Error(`two engines are named «${engine.name}»`);
    out[engine.name] = await runCorpus(dir, engine, options);
  }
  return out;
}

const sectionOf = (file: BaselineFile, registry: Registry, name: string): Baseline | undefined =>
  name === registry.today.name ? file : file.engines?.[name];
const prefix = (registry: Registry, name: string): string =>
  name === registry.today.name ? "" : `${name}: `;
/** Sections of engines the registry does not have: their rates and errors would be forgotten. */
const orphans = (file: BaselineFile, registry: Registry): string[] =>
  Object.keys(file.engines ?? {})
    .filter((name) => !enginesOf(registry).some((e) => e.name === name))
    .map((name) => `${name}: in the baseline, not in the registry`);

export interface EnginesVerdict extends Verdict {
  /** What the new engine does not meet yet and does not have to: it is not switched on, or the old one is still kept. */
  readonly pending: readonly string[];
  /** Rates that could not be compared. */
  readonly notes: readonly string[];
}

export function checkEngines(file: BaselineFile, registry: Registry, reports: Reports): EnginesVerdict {
  const problems = orphans(file, registry);
  const excused: string[] = [];
  const pending: string[] = [];
  const notes: string[] = [];
  if (registry.switchedOn && registry.next === null)
    problems.push("the new engine is switched on and absent");
  if (registry.oldRetired && !registry.switchedOn)
    problems.push("the old engine is retired and the new one is not switched on");
  for (const { name } of enginesOf(registry)) {
    const now = baselineOf(reports[name]!);
    const base = sectionOf(file, registry, name);
    const named = (line: string): string => prefix(registry, name) + line;
    if (base === undefined) problems.push(named("not in the baseline — rewrite the baseline"));
    else {
      const verdict = gate(base, now);
      problems.push(...[...verdict.problems, ...fallenRates(base, now)].map(named));
      excused.push(...verdict.excused.map(named));
      notes.push(...controlChanged(base, now).map(named));
    }
    if (name === registry.next?.name) {
      const { switchedOn, oldRetired } = registry;
      (switchedOn && oldRetired ? problems : pending).push(...rateMisses(now.rates).map(named));
      (switchedOn ? problems : pending).push(...silentMisses(now.files).map(named));
      const control = now.totals["new-held-out"];
      const hidden = control === undefined ? {} : { "group new-held-out": control };
      (switchedOn && oldRetired ? problems : pending).push(...silentMisses(hidden).map(named));
    }
  }
  return { problems, excused, pending, notes };
}

/** The new file of the baseline, and why it may not be written. */
export function rewriteOf(
  file: BaselineFile,
  registry: Registry,
  reports: Reports,
): {
  readonly refused: readonly string[];
  readonly written: BaselineFile;
  readonly notes: readonly string[];
} {
  const refused = orphans(file, registry);
  const notes: string[] = [];
  const others: Record<string, Baseline> = {};
  for (const { name } of enginesOf(registry)) {
    const now = baselineOf(reports[name]!);
    const base = sectionOf(file, registry, name);
    const named = (line: string): string => prefix(registry, name) + line;
    if (base !== undefined) {
      refused.push(...[...refusals(base, now), ...fallenRates(base, now)].map(named));
      notes.push(...controlChanged(base, now).map(named));
    }
    if (name !== registry.today.name) others[name] = now;
  }
  const today = baselineOf(reports[registry.today.name]!);
  return { refused, written: registry.next === null ? today : { ...today, engines: others }, notes };
}

const ENDINGS: readonly Ending[] = ["none", "one-tap", "several", "rules", "not-read"];
const ROWS: readonly (readonly [string, (files: readonly FileResult[]) => string])[] = [
  ["files", (files) => String(files.length)],
  [
    "silent files (errors)",
    (files) =>
      `${files.filter((f) => f.silent.length > 0).length} (${files.reduce((n, f) => n + f.silent.length, 0)})`,
  ],
  [
    `endings ${ENDINGS.join(" / ")}`,
    (files) => ENDINGS.map((e) => files.filter((f) => f.ending === e).length).join(" / "),
  ],
  ["balance reconciled", (files) => rateText(balanceRate(files))],
  ["profile first", (files) => rateText(profileRate(files))],
];

/** Beside «Перевірено», and never in its place: a file without an opening balance stays «Не перевірено» (ENG-07 FR 2). */
export const agreeLines = (reports: Reports): string[] =>
  Object.entries(reports).map(
    ([name, { files }]) =>
      `${name}: every printed balance check agrees, status «Перевірено» or not: ${rateText(agreeRate(files))}`,
  );

/** The engines beside each other, per named group. */
export function sideBySide(reports: Reports): string[] {
  const engines = Object.entries(reports);
  const out = [["group", "measure", ...engines.map(([name]) => name)].join(" | ")];
  for (const group of NAMED_GROUPS)
    for (const [label, of] of ROWS)
      out.push(
        [group, label, ...engines.map(([, r]) => of(r.files.filter((f) => f.group === group)))].join(" | "),
      );
  return out;
}
