/**
 * The strict measure over a corpus folder (ENG-12@engine FR 2, FR 9, FR 13) for any engine. Per-file results exist only
 * for the working group and «from-imports»; every other group has totals only, so nothing downstream can name a file of
 * it. No shares are computed here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { judge, type Judgement } from "./judge.ts";
import { checkCorpus, checkLines, GROUPS, NAMED_GROUPS, type CorpusFile, type Group } from "./marks.ts";
import type { Engine } from "./reading.ts";

export interface Totals {
  readonly files: number;
  readonly notRead: number;
  /** Files with a silent error in money or facts; `silentErrors` counts the errors. */
  readonly silentFiles: number;
  readonly silentErrors: number;
  readonly silentTextFiles: number;
  /** Files with an operation whose currency stays open: the engine is not told the account's. */
  readonly currencyOpenFiles: number;
}

export interface GroupTotals {
  readonly all: Totals;
  readonly withAccount: Totals;
  readonly withoutAccount: Totals;
}

export interface FileResult extends Judgement {
  readonly file: string;
  readonly group: Group;
}

export interface RunReport {
  readonly groups: Readonly<Partial<Record<Group, GroupTotals>>>;
  readonly files: readonly FileResult[];
}

const totalsOf = (list: readonly Judgement[]): Totals => ({
  files: list.length,
  notRead: list.filter((j) => !j.read).length,
  silentFiles: list.filter((j) => j.silent.length > 0).length,
  silentErrors: list.reduce((n, j) => n + j.silent.length, 0),
  silentTextFiles: list.filter((j) => j.silentText > 0).length,
  currencyOpenFiles: list.filter((j) => j.currencyOpen).length,
});

export async function runCorpus(dir: string, engine: Engine): Promise<RunReport> {
  const check = checkCorpus(dir);
  const problems = checkLines(check);
  if (problems.length > 0) throw new Error(`corpus marks are incomplete:\n${problems.join("\n")}`);
  const bytesOf = (name: string): Uint8Array => new Uint8Array(readFileSync(join(dir, name)));
  const judged: { truth: CorpusFile; result: Judgement }[] = [];
  for (const truth of check.files) {
    const { account, previousStatement, memory, uploadDate } = truth.conditions;
    try {
      const reading = await engine.read(bytesOf(truth.file), {
        accountKind: account?.kind ?? null,
        previousStatement: previousStatement === null ? null : bytesOf(previousStatement),
        memory,
        uploadDate,
      });
      judged.push({ truth, result: judge(truth, reading) });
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
    const chosen = (yes: boolean): Judgement[] =>
      list.filter((j) => (j.truth.conditions.account !== null) === yes).map((j) => j.result);
    groups[group] = {
      all: totalsOf(list.map((j) => j.result)),
      withAccount: totalsOf(chosen(true)),
      withoutAccount: totalsOf(chosen(false)),
    };
  }
  return {
    groups,
    files: judged
      .filter((j) => NAMED_GROUPS.has(j.truth.group))
      .map((j) => ({ file: j.truth.file, group: j.truth.group, ...j.result })),
  };
}

export function reportLines(report: RunReport): string[] {
  const out = [
    "group | account | files | not read | silent money/facts files (errors) | silent text files | currency open",
  ];
  for (const [group, totals] of Object.entries(report.groups))
    for (const [label, t] of [
      ["all", totals.all],
      ["chosen", totals.withAccount],
      ["none", totals.withoutAccount],
    ] as const)
      out.push(
        `${group} | ${label} | ${t.files} | ${t.notRead} | ${t.silentFiles} (${t.silentErrors}) | ${t.silentTextFiles} | ${t.currencyOpenFiles}`,
      );
  const wrong = report.files.filter((f) => f.silent.length > 0 || f.silentText > 0);
  if (wrong.length > 0) out.push("", "Files with silent errors (working and from-imports only):");
  for (const f of wrong) {
    const kinds = [...new Set(f.silent)].map((k) => `${k} ${f.silent.filter((x) => x === k).length}`);
    if (f.silentText > 0) kinds.push(`text ${f.silentText}`);
    out.push(`${f.file}: ${kinds.join(", ")}`);
  }
  return out;
}
