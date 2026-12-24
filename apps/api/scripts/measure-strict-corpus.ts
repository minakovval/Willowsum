/**
 * Prints the strict measure of today's engine on the corpus (ENG-12@engine FR 2, FR 9, FR 13): a report, not a gate yet.
 * Exit 1 only when a file's marks are incomplete. `node apps/api/scripts/measure-strict-corpus.ts`
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { todayEngine } from "./lib/measure/engine-today.ts";
import { checkCorpus, checkLines } from "./lib/measure/marks.ts";
import { reportLines, runCorpus } from "./lib/measure/run.ts";

const files = join(dirname(fileURLToPath(import.meta.url)), "..", "import-corpus", "files");
const problems = checkLines(checkCorpus(files));
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(reportLines(await runCorpus(files, todayEngine())).join("\n"));
process.exit(0);
