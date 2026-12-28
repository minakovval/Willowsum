/**
 * The strict measure of every engine of `lib/measure/engines.ts` on the corpus (ENG-12@engine FR 2–5, FR 10, FR 14–16):
 * prints each report and the engines beside each other, and checks them against `import-corpus/strict-baseline.json`
 * and the defect list `import-corpus/fixed-defects.json`, and checks the bank format descriptions
 * (`lib/measure/profiles.ts`); the vitest tests `gate.test.ts`, `defects.test.ts` and `profiles.test.ts` of
 * `lib/measure` are the same check in CI.
 * `node apps/api/scripts/measure-strict-corpus.ts [--write-baseline]` — the rewrite is refused when a file of the
 * baseline has a new silent error, when the working group's «no card» or «one tap» fell for another reason than lack
 * of proof, or when a rate of FR 10 fell.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prettyJson } from "./lib/corpus/json.ts";
import { checkDefects, fixtureProblems } from "./lib/measure/defects.ts";
import {
  checkEngines,
  enginesOf,
  measureEngines,
  rewriteOf,
  agreeLines,
  sideBySide,
  type BaselineFile,
} from "./lib/measure/engine-gate.ts";
import { REGISTRY } from "./lib/measure/engines.ts";
import { baselineOf, hiddenGrowth, newWithErrors, worseVariants, type Baseline } from "./lib/measure/gate.ts";
import { checkCorpus, checkLines } from "./lib/measure/marks.ts";
import { checkProfiles } from "./lib/measure/profiles.ts";
import { reportLines } from "./lib/measure/run.ts";
import { signProblems, SIGNS } from "./lib/measure/signs.ts";

const corpus = join(dirname(fileURLToPath(import.meta.url)), "..", "import-corpus");
const files = join(corpus, "files");
const path = join(corpus, "strict-baseline.json");
const fail = (lines: readonly string[]): never => {
  console.error(lines.join("\n"));
  process.exit(1);
};

const marks = [...checkLines(checkCorpus(files)), ...signProblems(SIGNS)];
if (marks.length > 0) fail(marks);
const reports = await measureEngines(files, REGISTRY, { variants: true });
for (const [name, report] of Object.entries(reports))
  console.log([`Engine «${name}»:`, ...reportLines(report), ""].join("\n"));
console.log([...sideBySide(reports), ...agreeLines(reports)].join("\n"));
const list: unknown = JSON.parse(readFileSync(join(corpus, "fixed-defects.json"), "utf8"));
const checked = checkDefects(list, { corpus, api: join(corpus, "..") }, REGISTRY.next !== null);
const defects = { ...checked, problems: [...checked.problems, ...fixtureProblems(list, corpus)] };
console.log(`\nЧекають на тест нового рушія: ${defects.waiting}`);
const outside = checked.outside ?? [];
console.log(`поза новим рушієм: ${outside.length}${outside.map((issue) => ` #${issue}`).join("")}`);
const profiles = checkProfiles();
if (profiles.lines.length > 0) console.log(["", ...profiles.lines].join("\n"));
const empty: Baseline = { files: {}, totals: {}, damaged: {}, rates: { balance: null, profile: null } };
const base: BaselineFile = existsSync(path)
  ? (JSON.parse(readFileSync(path, "utf8")) as BaselineFile)
  : empty;
if (process.argv.includes("--write-baseline")) {
  const { refused, written, notes } = rewriteOf(base, REGISTRY, reports);
  if (refused.length + defects.problems.length + profiles.problems.length > 0)
    fail(["", "Baseline not written:", ...refused, ...defects.problems, ...profiles.problems]);
  for (const { name } of enginesOf(REGISTRY)) {
    const was = (name === REGISTRY.today.name ? base : base.engines?.[name]) ?? empty;
    const now = baselineOf(reports[name]!);
    const accepted: readonly (readonly [string, readonly string[]])[] = [
      ["New files with silent errors", newWithErrors(was, now)],
      ["Hidden groups with more files and more silent errors", hiddenGrowth(was, now)],
      ["Worse on transformed or damaged files", worseVariants(was, now)],
    ];
    for (const [title, lines] of accepted)
      if (lines.length > 0) console.log(["", `${title} (${name}):`, ...lines].join("\n"));
  }
  if (notes.length > 0) console.log(["", ...notes].join("\n"));
  writeFileSync(path, prettyJson(written));
  console.log(`\nWritten: ${path}`);
} else {
  const { problems, excused, pending, notes } = checkEngines(base, REGISTRY, reports);
  if (notes.length > 0) console.log(["", ...notes].join("\n"));
  if (excused.length > 0) console.log(["", "Now asked for lack of proof:", ...excused].join("\n"));
  if (pending.length > 0) console.log(["", "Ще не виконано:", ...pending].join("\n"));
  const red = [...problems, ...defects.problems, ...profiles.problems];
  if (red.length > 0) fail(["", "The gate is red:", ...red]);
}
process.exit(0);
