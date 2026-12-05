/**
 * The CI regression of the template library (IMP-10@PoC FR 9, AC8): every template file of `import-library/templates`
 * is checked whole (the loader's own check) and read against its synthetic sample; a template without a sample, a
 * fingerprint that no longer matches its sample, or any silent critical error (a wrong amount, date, sign or currency,
 * or a lost or invented row the engine did not flag) fails the build. No database. Output: keys, rows and kinds — never
 * a cell of a sample.
 *   pnpm --filter @willowsum/api check:import-library [--root <library folder>]
 */
import { readFileSync } from "node:fs";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import {
  checkLibrarySource,
  describeProblem,
  judgeQuality,
  qualityRunOfCorpus,
  regressSample,
  type RegressionResult,
} from "../src/modules/import-recipes/index.ts";
import { LIBRARY_ROOT, readTemplateSources, sampleFor } from "./lib/import-library.ts";

const rootArg = process.argv.indexOf("--root");
const root = rootArg > 0 && process.argv[rootArg + 1] ? process.argv[rootArg + 1]! : LIBRARY_ROOT;
const parser = isolatedStatementParser();
let failures = 0;
const results: RegressionResult[] = [];
const sources = readTemplateSources(root);
for (const source of sources) {
  const checked = checkLibrarySource(source);
  if (!checked.ok) {
    for (const p of checked.problems) console.error(describeProblem(p));
    failures++;
    continue;
  }
  const { file } = checked.checked;
  const sample = sampleFor(file.key, root);
  if (!sample?.expected) {
    console.error(
      `${source.file}: NO_SAMPLE for ${file.key} (samples/${file.key}.csv or .xlsx with ${file.key}.expected.json)`,
    );
    failures++;
    continue;
  }
  const result = await regressSample(parser, file, readFileSync(sample.path), sample.expected);
  results.push(result);
  console.log(
    `${file.key} v${file.version}: ${sample.expected.rows.length} rows, ${result.problems.length} differences, ${result.silent} silent`,
  );
  for (const p of result.problems)
    if (p.silent)
      console.error(`${source.file}: SILENT_${p.kind.toUpperCase().replace("-", "_")} at row ${p.row}`);
  if (result.silent > 0) failures++;
}
console.log(`library: ${sources.length} templates, ${failures} failing`);
// IMP-06@PoC v2 AC15: the quality gate on the same run; a failed threshold fails the build, it is not a warning.
const verdict = judgeQuality(qualityRunOfCorpus(results), null);
console.log(`quality gate: ${verdict.passed ? "passed" : "FAILED"}`);
if (!verdict.passed) console.error(`QUALITY_GATE_FAILED: ${verdict.failures.join(", ")}`);
process.exit(failures > 0 || !verdict.passed ? 1 : 0);
