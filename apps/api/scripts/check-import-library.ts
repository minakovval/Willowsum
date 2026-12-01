/**
 * The CI regression of the template library (IMP-10@PoC FR 9, AC8): every template file of `import-library/templates`
 * is checked whole (the loader's own check) and read against its synthetic sample; a template without a sample, a
 * fingerprint that no longer matches its sample, or any silent critical error (a wrong amount, date, sign or currency,
 * or a lost or invented row the engine did not flag) fails the build. No database. Output: keys, rows and kinds — never
 * a cell of a sample.
 *   pnpm --filter @willowsum/api check:import-library
 */
import { readFileSync } from "node:fs";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { checkLibrarySource, describeProblem, regressSample } from "../src/modules/import-recipes/index.ts";
import { readTemplateSources, sampleFor } from "./lib/import-library.ts";

const parser = isolatedStatementParser();
let failures = 0;
const sources = readTemplateSources();
for (const source of sources) {
  const checked = checkLibrarySource(source);
  if (!checked.ok) {
    for (const p of checked.problems) console.error(describeProblem(p));
    failures++;
    continue;
  }
  const { file } = checked.checked;
  const sample = sampleFor(file.key);
  if (!sample?.expected) {
    console.error(
      `${source.file}: NO_SAMPLE for ${file.key} (samples/${file.key}.csv or .xlsx with ${file.key}.expected.json)`,
    );
    failures++;
    continue;
  }
  const result = await regressSample(parser, file, readFileSync(sample.path), sample.expected);
  console.log(
    `${file.key} v${file.version}: ${sample.expected.rows.length} rows, ${result.problems.length} differences, ${result.silent} silent`,
  );
  for (const p of result.problems)
    if (p.silent)
      console.error(`${source.file}: SILENT_${p.kind.toUpperCase().replace("-", "_")} at row ${p.row}`);
  if (result.silent > 0) failures++;
}
console.log(`library: ${sources.length} templates, ${failures} failing`);
process.exit(failures > 0 ? 1 : 0);
