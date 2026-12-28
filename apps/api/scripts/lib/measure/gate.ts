/**
 * The change gate (ENG-12@engine FR 4, FR 5): the report against the committed baseline. Per-file entries only for the
 * named groups, totals for the rest, so a red check never names a file of a hidden group.
 */
import type { ControlRates, Rates } from "./limits.ts";
import { NAMED_GROUPS, type Group } from "./marks.ts";
import type { Counts, Ending, RunReport } from "./run.ts";

export interface FileEntry {
  readonly group: Group;
  /** Silent errors in money and facts, per kind. */
  readonly silent: Counts;
  readonly ending: Ending;
  readonly unproven: number;
  readonly other: number;
  /** Transformations that change the operations read: known failures. */
  readonly transforms: readonly string[];
  /** «Перевірено», for a working file in the balance rate of FR 10; absent for every other. */
  readonly verified?: boolean;
}

export interface GroupEntry {
  readonly files: number;
  readonly silent: Counts;
  readonly unproven: number;
  readonly other: number;
  readonly transforms: Counts;
}

export interface Baseline {
  readonly files: Readonly<Record<string, FileEntry>>;
  readonly totals: Readonly<Partial<Record<Group, GroupEntry>>>;
  /** Damaged files that got «Перевірено», per kind of damage. */
  readonly damaged: Counts;
  /** The rates of FR 10 over this set; what must not fall is compared over common files (`limits.ts`). */
  readonly rates: Rates;
  /** The control group as a whole; absent with no file in it. */
  readonly control?: ControlRates;
}

export interface Verdict {
  readonly problems: readonly string[];
  /** Files that left «no card» or «one tap» for lack of proof (EC1): listed apart, no failure. */
  readonly excused: readonly string[];
}

const counted = (list: readonly string[]): Counts => {
  const out: Record<string, number> = {};
  for (const key of [...list].sort()) out[key] = (out[key] ?? 0) + 1;
  return out;
};

export function baselineOf(report: RunReport): Baseline {
  return {
    files: Object.fromEntries(
      report.files.map((f) => [
        f.file,
        {
          group: f.group,
          silent: counted(f.silent),
          ending: f.ending,
          unproven: f.unproven,
          other: f.other,
          transforms: [...f.transforms].sort(),
          ...(f.group === "working" && f.balances && f.knownFormat ? { verified: f.verified } : {}),
        },
      ]),
    ),
    totals: Object.fromEntries(
      Object.entries(report.groups)
        .filter(([group]) => !NAMED_GROUPS.has(group as Group))
        .map(([group, t]) => [
          group,
          {
            files: t.all.files,
            silent: t.all.silentByKind,
            unproven: t.all.unproven,
            other: t.all.other,
            transforms: t.all.transformFails,
          },
        ]),
    ),
    damaged: Object.fromEntries(Object.entries(report.damaged).map(([kind, d]) => [kind, d.verified])),
    rates: report.rates,
    ...(report.control === undefined ? {} : { control: report.control }),
  };
}

/** The keys whose count grew, as «key was → is». */
const grown = (was: Counts, is: Counts): string[] =>
  Object.entries(is)
    .filter(([key, n]) => n! > (was[key] ?? 0))
    .map(([key, n]) => `${key} ${was[key] ?? 0} → ${n}`);

/** The keys whose count fell, as «key was → is». */
const fallen = (was: Counts, is: Counts): string[] =>
  Object.entries(was)
    .filter(([key, n]) => (is[key] ?? 0) < n!)
    .map(([key, n]) => `${key} ${n} → ${is[key] ?? 0}`);

const NO_GROUP: GroupEntry = { files: 0, silent: {}, unproven: 0, other: 0, transforms: {} };
type Open = Pick<FileEntry, "unproven" | "other">;
/** More is open for lack of proof and nothing more for any other reason (EC1). */
const askedForProof = (was: Open, is: Open): boolean => is.unproven > was.unproven && is.other <= was.other;
const groupsOf = (a: Baseline, b: Baseline): Group[] => [
  ...new Set([...Object.keys(a.totals), ...Object.keys(b.totals)] as Group[]),
];

/** A file that was «Перевірено» and is not: a fall of its own, whatever the other files did to the rate. */
const unproved = (file: string, was: FileEntry, is: FileEntry): string[] =>
  was.verified === true && is.verified === false ? [`${file}: no longer «Перевірено»`] : [];

/** The working group's «no card» and «one tap» must not fall, the excused files counted as staying. */
function endings(base: Baseline, now: Baseline): Verdict {
  const problems: string[] = [];
  const excused = new Set<string>();
  const both = Object.entries(now.files).flatMap(([file, is]) => {
    const was = base.files[file];
    return was && is.group === "working" ? [{ file, was, is }] : [];
  });
  const rules: readonly (readonly [string, readonly Ending[]])[] = [
    ["«no card»", ["none"]],
    ["«no card» and «one tap»", ["none", "one-tap"]],
  ];
  for (const [label, kept] of rules) {
    const lost = both.filter((f) => kept.includes(f.was.ending) && !kept.includes(f.is.ending));
    const forProof = lost.filter(
      ({ was, is }) => is.ending !== "not-read" && is.ending !== "rules" && askedForProof(was, is),
    );
    for (const f of forProof) excused.add(f.file);
    const was = both.filter((f) => kept.includes(f.was.ending)).length;
    const is = both.filter((f) => kept.includes(f.is.ending)).length;
    if (is + forProof.length < was)
      for (const f of lost.filter((x) => !forProof.includes(x)))
        problems.push(`${f.file}: the working group's ${label} fell (${f.was.ending} → ${f.is.ending})`);
  }
  return { problems, excused: [...excused].sort() };
}

export function gate(base: Baseline, now: Baseline): Verdict {
  const problems: string[] = [];
  // A wrong guess turned into a question is no silent error any more: listed apart, not red (EC1).
  const asked: string[] = [];
  const rewrite = "rewrite the baseline";
  for (const file of Object.keys(base.files))
    if (!now.files[file]) problems.push(`${file}: in the baseline, not in the corpus — ${rewrite}`);
  for (const [file, is] of Object.entries(now.files)) {
    const was = base.files[file];
    if (!was || was.group !== is.group) {
      problems.push(`${file}: not in the baseline — ${rewrite}`);
      continue;
    }
    if ((was.verified === undefined) !== (is.verified === undefined))
      problems.push(`${file}: in or out of the balance rate — ${rewrite}`);
    if (was.verified === false && is.verified === true)
      problems.push(`${file}: now «Перевірено» — ${rewrite}`);
    problems.push(...unproved(file, was, is));
    for (const kind of grown(was.silent, is.silent)) problems.push(`${file}: new silent error: ${kind}`);
    const fixed = fallen(was.silent, is.silent);
    if (fixed.length > 0 && is.ending !== "not-read" && is.ending !== "rules" && askedForProof(was, is))
      asked.push(file);
    else for (const kind of fixed) problems.push(`${file}: silent error fixed (${kind}) — ${rewrite}`);
    for (const t of is.transforms)
      if (!was.transforms.includes(t)) problems.push(`${file}: ${t} now changes the operations`);
    for (const t of was.transforms)
      if (!is.transforms.includes(t)) problems.push(`${file}: ${t} is fixed — ${rewrite}`);
  }
  for (const group of groupsOf(base, now)) {
    const was = base.totals[group] ?? NO_GROUP;
    const is = now.totals[group] ?? NO_GROUP;
    if (was.files !== is.files)
      problems.push(`group ${group}: ${was.files} → ${is.files} files — ${rewrite}`);
    for (const kind of grown(was.silent, is.silent))
      problems.push(`group ${group}: new silent error: ${kind}`);
    const fixed = fallen(was.silent, is.silent);
    if (fixed.length > 0 && was.files === is.files && askedForProof(was, is)) asked.push(`group ${group}`);
    else for (const kind of fixed) problems.push(`group ${group}: silent error fixed (${kind}) — ${rewrite}`);
    for (const t of grown(was.transforms, is.transforms))
      problems.push(`group ${group}: transformation changes the operations: ${t}`);
    for (const t of fallen(was.transforms, is.transforms))
      problems.push(`group ${group}: transformation fixed (${t}) — ${rewrite}`);
  }
  // Other files in the same number; another number is already said above.
  const files = (b: Baseline): number => b.totals["new-held-out"]?.files ?? 0;
  if (base.control?.composition !== now.control?.composition && files(base) === files(now))
    problems.push(`group new-held-out: composition changed — ${rewrite}`);
  for (const kind of grown(base.damaged, now.damaged))
    problems.push(`damaged files that got «Перевірено»: ${kind}`);
  for (const kind of fallen(base.damaged, now.damaged))
    problems.push(`damaged files that got «Перевірено» fixed: ${kind} — ${rewrite}`);
  const tapped = endings(base, now);
  return {
    problems: [...problems, ...tapped.problems],
    excused: [...new Set([...asked, ...tapped.excused])].sort(),
  };
}

/**
 * Why the baseline may not be rewritten: an existing file has more silent money or fact errors than before or is no
 * longer «Перевірено», or the
 * working group's «no card» or «one tap» fell for another reason than lack of proof (FR 4). A hidden
 * group has totals only, so with new files in it its growth cannot be told from theirs and is accepted.
 */
export function refusals(base: Baseline, now: Baseline): string[] {
  const out: string[] = [];
  for (const [file, is] of Object.entries(now.files)) {
    const was = base.files[file];
    if (!was) continue;
    for (const kind of grown(was.silent, is.silent)) out.push(`${file}: ${kind}`);
    out.push(...unproved(file, was, is));
  }
  for (const group of groupsOf(base, now)) {
    const was = base.totals[group];
    const is = now.totals[group];
    if (was && is && is.files <= was.files)
      for (const kind of grown(was.silent, is.silent)) out.push(`group ${group}: ${kind}`);
  }
  return [...out, ...endings(base, now).problems];
}

/** Hidden groups with more files and more silent errors: accepted by a rewrite (see `refusals`), and printed. */
export const hiddenGrowth = (base: Baseline, now: Baseline): string[] =>
  groupsOf(base, now).flatMap((group) => {
    const was = base.totals[group] ?? NO_GROUP;
    const is = now.totals[group] ?? NO_GROUP;
    return is.files > was.files ? grown(was.silent, is.silent).map((kind) => `group ${group}: ${kind}`) : [];
  });

/** More transformations that change the reading, more damaged files «Перевірено»: accepted by a rewrite, and printed. */
export const worseVariants = (base: Baseline, now: Baseline): string[] => [
  ...Object.entries(now.files).flatMap(([file, is]) =>
    is.transforms.filter((t) => !base.files[file]?.transforms.includes(t)).map((t) => `${file}: ${t}`),
  ),
  ...groupsOf(base, now).flatMap((group) =>
    grown((base.totals[group] ?? NO_GROUP).transforms, (now.totals[group] ?? NO_GROUP).transforms).map(
      (t) => `group ${group}: ${t}`,
    ),
  ),
  ...grown(base.damaged, now.damaged).map((kind) => `damaged files that got «Перевірено»: ${kind}`),
];

/** New entries with silent errors: accepted by a rewrite, and printed. */
export const newWithErrors = (base: Baseline, now: Baseline): string[] =>
  Object.entries(now.files)
    .filter(([file, f]) => !base.files[file] && Object.keys(f.silent).length > 0)
    .map(
      ([file, f]) =>
        `${file}: ${Object.entries(f.silent)
          .map(([k, n]) => `${k} ${n}`)
          .join(", ")}`,
    );
