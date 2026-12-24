/**
 * The strict measure of today's engine on the corpus (ENG-12@engine FR 2–5, FR 16): prints the report and checks it
 * against `import-corpus/strict-baseline.json`; the vitest test `lib/measure/gate.test.ts` is the same check in CI.
 * `node apps/api/scripts/measure-strict-corpus.ts [--write-baseline]` — the rewrite is refused when a file of the
 * baseline has a new silent error.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prettyJson } from "./lib/corpus/json.ts";
import { inProcessEngine } from "./lib/measure/engine-today.ts";
import {
  baselineOf,
  gate,
  hiddenGrowth,
  newWithErrors,
  refusals,
  worseVariants,
  type Baseline,
} from "./lib/measure/gate.ts";
import { checkCorpus, checkLines } from "./lib/measure/marks.ts";
import { reportLines, runCorpus } from "./lib/measure/run.ts";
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
const report = await runCorpus(files, inProcessEngine(), { variants: true });
console.log(reportLines(report).join("\n"));
const now = baselineOf(report);
const base: Baseline = existsSync(path)
  ? (JSON.parse(readFileSync(path, "utf8")) as Baseline)
  : { files: {}, totals: {}, damaged: {} };
if (process.argv.includes("--write-baseline")) {
  const refused = refusals(base, now);
  if (refused.length > 0) fail(["", "Baseline not written:", ...refused]);
  const added = newWithErrors(base, now);
  if (added.length > 0) console.log(["", "New files with silent errors:", ...added].join("\n"));
  const hidden = hiddenGrowth(base, now);
  if (hidden.length > 0)
    console.log(["", "Hidden groups with more files and more silent errors:", ...hidden].join("\n"));
  const worse = worseVariants(base, now);
  if (worse.length > 0) console.log(["", "Worse on transformed or damaged files:", ...worse].join("\n"));
  writeFileSync(path, prettyJson(now));
  console.log(`\nWritten: ${path}`);
} else {
  const { problems, excused } = gate(base, now);
  if (excused.length > 0) console.log(["", "Now asked for lack of proof:", ...excused].join("\n"));
  if (problems.length > 0) fail(["", "The gate is red:", ...problems]);
}
process.exit(0);
