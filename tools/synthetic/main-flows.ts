/**
 * Invented acceptance files of the main-flows release (G20 part 1):
 *   node tools/synthetic/main-flows.ts --out <dir> [--seed willowsum]
 * Writes five files (account column, sheets by account, sheets by year, category breakdown, accounts as
 * columns) and truth.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { generateMainFlows } from "./src/main-flows/index.ts";

const { values } = parseArgs({ options: { out: { type: "string" }, seed: { type: "string", default: "willowsum" } } });
if (!values.out) {
  console.error("Usage: main-flows.ts --out <dir> [--seed s]");
  process.exit(2);
}
const { truth, files } = generateMainFlows(values.seed);
mkdirSync(values.out, { recursive: true });
for (const f of files) writeFileSync(path.join(values.out, f.file.path), f.bytes);
writeFileSync(path.join(values.out, "truth.json"), `${JSON.stringify(truth, null, 2)}\n`);
console.log(JSON.stringify({ seed: truth.seed, files: files.map((f) => `${f.file.path}:${f.file.rowCount}`) }));
