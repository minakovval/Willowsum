/**
 * The strict measure over a corpus folder (ENG-12@engine FR 2, FR 9, FR 13) for any engine. Per-file results exist only
 * for the working group and «from-imports»; every other group has totals only, so nothing downstream can name a file of
 * it. With `variants`, every file is also read transformed and damaged (FR 5).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { upperBound } from "./bound.ts";
import { same } from "./compare.ts";
import { isRight, judge, type Judgement } from "./judge.ts";
import {
  agreeRateOf,
  controlOf,
  ratesOf,
  type ControlRates,
  type Rate,
  type RatedFile,
  type Rates,
} from "./limits.ts";
import { checkCorpus, checkLines, GROUPS, NAMED_GROUPS, type CorpusFile, type Group } from "./marks.ts";
import type { Engine, EngineInput, Outcome, Property, Reading } from "./reading.ts";
import { damaged, transformations, type Damage, type Transformation } from "./variants.ts";

export type Counts = Readonly<Partial<Record<string, number>>>;

/** How the file ended for the person. */
export type Ending = Outcome | "not-read";

export interface FileMeasure extends Judgement, Omit<RatedFile, "group"> {
  readonly ending: Ending;
  /** Open properties for lack of proof, and for any other reason (FR 4, EC1). */
  readonly unproven: number;
  readonly other: number;
  /** Transformations that changed the operations read. */
  readonly transforms: readonly Transformation[];
}

export interface FileResult extends FileMeasure {
  readonly file: string;
  readonly group: Group;
}

export interface Totals {
  readonly files: number;
  readonly notRead: number;
  readonly noCard: number;
  /** One tap, of the first file of an account and of a next one (a previous statement or memory is known). */
  readonly oneTapFirst: number;
  readonly oneTapNext: number;
  readonly several: number;
  readonly rules: number;
  /** Files with an error that a mark is about. */
  readonly markedFiles: number;
  /** Files with a silent error in money or facts; `silentErrors` counts the errors. */
  readonly silentFiles: number;
  readonly silentErrors: number;
  readonly silentByKind: Counts;
  readonly silentTextFiles: number;
  /** Files with an operation whose currency stays open: the engine is not told the account's. */
  readonly currencyOpenFiles: number;
  readonly right: number;
  readonly rightMarked: number;
  /** Read files with balances in the truth, and those of them not «Перевірено». */
  readonly balancedFiles: number;
  readonly notVerified: number;
  /** The trials of the upper bound: read formats and fields; the formats with a silent error. */
  readonly formats: number;
  readonly silentFormats: number;
  readonly fields: number;
  /** All files of the cut are invented. */
  readonly invented: boolean;
  readonly transformFails: Counts;
  /** Open properties for lack of proof, and for any other reason (FR 4, EC1). */
  readonly unproven: number;
  readonly other: number;
}

export interface GroupTotals {
  readonly all: Totals;
  readonly withAccount: Totals;
  readonly withoutAccount: Totals;
  readonly regions: Readonly<Record<string, Totals>>;
  readonly types: Readonly<Record<string, Totals>>;
}

export interface RunReport {
  /** Totals over the files FR 10 is about, hidden groups among them: no names. */
  readonly rates: Rates;
  /** Over the files of the balance rate: those whose printed balance checks agree; no limit, not in the baseline. */
  readonly agree: Rate;
  /** The control group as a whole, for the comparison with the baseline; absent with no file in it. */
  readonly control?: ControlRates;
  readonly groups: Readonly<Partial<Record<Group, GroupTotals>>>;
  readonly files: readonly FileResult[];
  /** Per kind of damage: the damaged files and those of them «Перевірено». */
  readonly damaged: Readonly<Partial<Record<Damage, { files: number; verified: number }>>>;
}

export const OUTSIDE_REGIONS = "поза регіонами цього релізу";

function regionOf({ country, region }: CorpusFile): string {
  if (country === "GB" || country === "US" || country === "CA") return country;
  return region === "europe" ? "Europe" : OUTSIDE_REGIONS;
}

/** Date, amount, currency, sign, account and text of every operation are what the original gave. */
function sameOperations(a: Reading, b: Reading): boolean {
  const equal = (x: string | null, y: string | null): boolean => (x === null ? y === null : same(x, y));
  return (
    b.read &&
    a.operations.length === b.operations.length &&
    a.operations.every((o, i) => {
      const t = b.operations[i]!;
      return (
        equal(o.amount, t.amount) &&
        (["date", "currency", "account", "description", "declined"] as const).every((k) => o[k] === t[k])
      );
    })
  );
}

/** The fields checked in one operation: date, amount, sign, currency, account. */
const FIELDS = 5;

interface Judged {
  readonly truth: CorpusFile;
  readonly result: FileMeasure;
}

const count = <T>(list: readonly T[], test: (x: T) => boolean): number => list.filter(test).length;
const sum = <T>(list: readonly T[], of: (x: T) => number): number => list.reduce((n, x) => n + of(x), 0);
const tally = (keys: readonly string[]): Counts => {
  const out: Record<string, number> = {};
  for (const key of keys) out[key] = (out[key] ?? 0) + 1;
  return out;
};

function totalsOf(list: readonly Judged[]): Totals {
  const read = list.filter((j) => j.result.read);
  const next = ({ conditions }: CorpusFile): boolean =>
    conditions.previousStatement !== null || conditions.memory !== null;
  const ending = (e: Ending): number => count(list, (j) => j.result.ending === e);
  const formats = (of: readonly Judged[]): number =>
    new Set(of.map((j) => j.truth.formatKey ?? j.truth.file)).size;
  const balanced = read.filter((j) => j.result.balances);
  return {
    files: list.length,
    notRead: ending("not-read"),
    noCard: ending("none"),
    oneTapFirst: count(list, (j) => j.result.ending === "one-tap" && !next(j.truth)),
    oneTapNext: count(list, (j) => j.result.ending === "one-tap" && next(j.truth)),
    several: ending("several"),
    rules: ending("rules"),
    markedFiles: count(list, (j) => j.result.marked > 0),
    silentFiles: count(list, (j) => j.result.silent.length > 0),
    silentErrors: sum(list, (j) => j.result.silent.length),
    silentByKind: tally(list.flatMap((j) => j.result.silent)),
    silentTextFiles: count(list, (j) => j.result.silentText > 0),
    currencyOpenFiles: count(list, (j) => j.result.currencyOpen),
    right: sum(list, (j) => j.result.right),
    rightMarked: sum(list, (j) => j.result.rightMarked),
    balancedFiles: balanced.length,
    notVerified: count(balanced, (j) => !j.result.verified),
    formats: formats(read),
    silentFormats: formats(read.filter((j) => j.result.silent.length > 0)),
    fields: sum(read, (j) => FIELDS * j.truth.rows.length),
    invented: list.every((j) => j.truth.origin.kind === "invented"),
    transformFails: tally(list.flatMap((j) => j.result.transforms)),
    unproven: sum(list, (j) => j.result.unproven),
    other: sum(list, (j) => j.result.other),
  };
}

const by = (list: readonly Judged[], key: (t: CorpusFile) => string): Record<string, Totals> => {
  const keys = [...new Set(list.map((j) => key(j.truth)))].sort();
  return Object.fromEntries(keys.map((k) => [k, totalsOf(list.filter((j) => key(j.truth) === k))]));
};

const openOf = (reading: Reading): { unproven: number; other: number } => {
  const marks: { covers: readonly Property[]; unproven?: readonly Property[] }[] = reading.read
    ? [reading, ...reading.operations]
    : [];
  const unproven = sum(marks, (m) => m.unproven?.length ?? 0);
  return { unproven, other: sum(marks, (m) => m.covers.length) - unproven };
};

const sha256 = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

/** Null — the engine offers no readings. An empty list, or a file not read, has no right one first. */
function firstRight(truth: CorpusFile, { read, offered }: Reading): boolean | null {
  if (offered === null) return null;
  const first = offered[0];
  return read && first !== undefined && isRight(truth, first);
}

export async function runCorpus(
  dir: string,
  engine: Engine,
  options: { readonly variants?: boolean } = {},
): Promise<RunReport> {
  const check = checkCorpus(dir);
  const problems = checkLines(check);
  if (problems.length > 0) throw new Error(`corpus marks are incomplete:\n${problems.join("\n")}`);
  const bytesOf = (name: string): Uint8Array => new Uint8Array(readFileSync(join(dir, name)));
  const judged: Judged[] = [];
  const controlDigests: string[] = [];
  const harmed: Partial<Record<Damage, { files: number; verified: number }>> = {};
  for (const truth of check.files) {
    const { account, previousStatement, memory, uploadDate } = truth.conditions;
    try {
      const bytes = bytesOf(truth.file);
      // With its truth: a changed mark or balance would otherwise move the group's rates unseen.
      if (truth.group === "new-held-out")
        controlDigests.push(sha256(bytes) + sha256(bytesOf(`${truth.file}.expected.json`)));
      const input: EngineInput = {
        accountKind: account?.kind ?? null,
        previousStatement: previousStatement === null ? null : bytesOf(previousStatement),
        memory,
        uploadDate,
      };
      const reading = await engine.read(bytes, input);
      const transforms: Transformation[] = [];
      if (options.variants) {
        for (const v of reading.read ? transformations(truth, bytes) : [])
          if (!sameOperations(reading, await engine.read(v.bytes, input))) transforms.push(v.kind);
        for (const v of damaged(truth, bytes)) {
          const result = await engine.read(v.bytes, input);
          const seen = (harmed[v.kind] ??= { files: 0, verified: 0 });
          seen.files++;
          if (result.read && result.balance === "verified") seen.verified++;
        }
      }
      judged.push({
        truth,
        result: {
          ...judge(truth, reading),
          ...openOf(reading),
          ending: reading.read ? reading.outcome : "not-read",
          transforms,
          balances: truth.opening !== undefined || truth.closing !== undefined,
          // The balance of the file as given is proven.
          verified: reading.read && reading.balance === "verified",
          agrees: reading.read && reading.balancesAgree === true,
          knownFormat: truth.knownFormat ?? true,
          profileFirst: firstRight(truth, reading),
        },
      });
    } catch (error) {
      if (NAMED_GROUPS.has(truth.group)) throw new Error(`${truth.file}: ${String(error)}`, { cause: error });
      // Neither the name nor the error, which may quote the file.
      // eslint-disable-next-line preserve-caught-error -- the cause would name the control group's file
      throw new Error(`the measure failed on a file of the group ${truth.group}`);
    }
  }
  const groups: Partial<Record<Group, GroupTotals>> = {};
  for (const group of GROUPS) {
    const list = judged.filter((j) => j.truth.group === group);
    if (list.length === 0) continue;
    const chosen = (yes: boolean) => list.filter((j) => (j.truth.conditions.account !== null) === yes);
    groups[group] = {
      all: totalsOf(list),
      withAccount: totalsOf(chosen(true)),
      withoutAccount: totalsOf(chosen(false)),
      regions: by(list, regionOf),
      // Without a dot no type: the whole name would be printed, a hidden group's too (FR 2).
      types: by(list, (t) => /\.([^.]+)$/.exec(t.file)?.[1] ?? "none"),
    };
  }
  const rated = judged.map((j) => ({ ...j.result, group: j.truth.group }));
  return {
    rates: ratesOf(rated),
    agree: agreeRateOf(rated),
    ...(controlDigests.length === 0
      ? {}
      : // Of all the group's files and truths at once: it tells that the group changed, and names no file.
        { control: controlOf(rated, sha256(controlDigests.sort().join())) }),
    groups,
    files: judged
      .filter((j) => NAMED_GROUPS.has(j.truth.group))
      .map((j) => ({ file: j.truth.file, group: j.truth.group, ...j.result })),
    damaged: harmed,
  };
}

const percent = (share: number): string => `${(share * 100).toFixed(1).replace(".", ",")} %`;
const share = (part: number, whole: number): string =>
  whole === 0 ? "—" : `${percent(part / whole)} (${part}/${whole})`;
/** 95 % upper bound of the silent errors; marked as of invented files where they are (FR 3). */
const bound = (errors: number, trials: number, invented: boolean): string =>
  `≤ ${percent(upperBound(errors, trials))} (${errors}/${trials})${invented ? " для вигаданих файлів" : ""}`;

const HEADER =
  "group | cut | files | no card | one tap first | one tap next | several | rules | not read | marked errors | " +
  "silent money/facts files (errors) | silent text files | currency open | right with a mark | «Не перевірено» | " +
  "silent bound by formats | silent bound by fields";

const line = (group: string, cut: string, t: Totals): string =>
  [
    group,
    cut,
    t.files,
    t.noCard,
    t.oneTapFirst,
    t.oneTapNext,
    t.several,
    t.rules,
    t.notRead,
    t.markedFiles,
    `${t.silentFiles} (${t.silentErrors})`,
    t.silentTextFiles,
    t.currencyOpenFiles,
    share(t.rightMarked, t.right),
    share(t.notVerified, t.balancedFiles),
    bound(t.silentFormats, t.formats, t.invented),
    bound(Math.min(t.silentErrors, t.fields), t.fields, t.invented),
  ].join(" | ");

export function reportLines(report: RunReport): string[] {
  const out = [HEADER];
  for (const [group, totals] of Object.entries(report.groups)) {
    out.push(line(group, "all", totals.all));
    out.push(line(group, "account chosen", totals.withAccount));
    out.push(line(group, "account none", totals.withoutAccount));
    for (const [region, t] of Object.entries(totals.regions)) out.push(line(group, `region ${region}`, t));
    for (const [type, t] of Object.entries(totals.types)) out.push(line(group, `type ${type}`, t));
  }
  const wrong = report.files.filter((f) => f.silent.length > 0 || f.silentText > 0);
  if (wrong.length > 0) out.push("", "Files with silent errors (working and from-imports only):");
  for (const f of wrong) {
    const kinds = Object.entries(tally(f.silent)).map(([k, n]) => `${k} ${n}`);
    if (f.silentText > 0) kinds.push(`text ${f.silentText}`);
    out.push(`${f.file}: ${kinds.join(", ")}`);
  }
  const fails = Object.entries(report.groups).flatMap(([group, t]) =>
    Object.entries(t.all.transformFails).map(([kind, n]) => `${group} ${kind}: ${n}`),
  );
  if (fails.length > 0) out.push("", "Transformations that changed the operations (files):", ...fails);
  const harmed = Object.entries(report.damaged);
  if (harmed.length > 0)
    out.push(
      "",
      "Damaged files that got «Перевірено»:",
      ...harmed.map(([kind, d]) => `${kind}: ${d.verified} of ${d.files}`),
    );
  return out;
}
