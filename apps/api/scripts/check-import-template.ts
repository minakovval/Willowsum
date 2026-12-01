/**
 * The developer's check of a template on a sample (IMP-10@PoC FR 8, AC6): how the template file reads a sample file —
 * whether the fingerprint matches, the similarity, the engine's versions, the warnings, the totals by row state and the
 * first 50 rows of each table. Nothing is stored and no database is used. Samples are synthetic or de-identified files
 * only (never a real statement).
 *   node scripts/check-import-template.ts <template file> <sample file>
 */
import { readFileSync } from "node:fs";
import {
  PARSE_ENGINE_VERSION,
  PARSE_PROFILE_SET_VERSION,
  isolatedStatementParser,
} from "../src/modules/file-parsers/index.ts";
import { checkLibrarySource, describeProblem, readSample } from "../src/modules/import-recipes/index.ts";

const [templatePath, samplePath] = process.argv.slice(2);
if (!templatePath || !samplePath || process.argv.length !== 4) {
  console.error("Usage: node scripts/check-import-template.ts <template file> <sample file>");
  process.exit(2);
}
const checked = checkLibrarySource({ file: templatePath, text: readFileSync(templatePath, "utf8") });
if (!checked.ok) {
  for (const p of checked.problems) console.error(describeProblem(p));
  process.exit(1);
}
const report = await readSample(isolatedStatementParser(), checked.checked.file, readFileSync(samplePath));
const { fingerprint, similarity, warnings, rowStates, tables } = report;
console.log(
  `template: ${checked.checked.file.key} v${checked.checked.file.version} (${checked.checked.file.status})`,
);
console.log(
  `fingerprint: ${fingerprint.matches ? "match" : "differs"} (template ${fingerprint.template}, sample ${fingerprint.sample ?? "none"})`,
);
console.log(`similarity: ${similarity ?? "n/a"}`);
console.log(`engine: ${PARSE_ENGINE_VERSION}, bank profiles: ${PARSE_PROFILE_SET_VERSION}`);
console.log(
  `warnings: ${warnings.length === 0 ? "none" : warnings.map((w) => `${w.code} ${w.path}`).join("; ")}`,
);
console.log(`rows: ok ${rowStates.ok}, flagged ${rowStates.flagged}, filtered ${rowStates.filtered}`);
for (const [i, table] of tables.entries()) {
  console.log(`table ${i + 1}: ${table.rowCount} rows, first ${table.rows.length}`);
  for (const r of table.rows)
    console.log(
      `  ${r.row}\t${r.date ?? "-"}\t${r.amount ?? "-"}\t${r.currency ?? "-"}${r.flags.length ? `\t[${r.flags.join(",")}]` : ""}`,
    );
}
process.exit(0);
