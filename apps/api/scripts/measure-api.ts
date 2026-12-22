/**
 * NFR-04@accounts: measures the API's speed on a space of 100 000 synthetic transactions in three currencies and writes
 * a report (JSON and Markdown). How to run and read it: docs/ops/api-performance.md.
 *   pnpm db:test run -- node apps/api/scripts/measure-api.ts --label "<where>" [--out <dir>] [--runs 100] [--previous <report.json>]
 * DATABASE_URL: a superuser URL of an empty database on this machine. Exit code: 0 every scenario within its
 * threshold, 1 one is not, 2 the measurement could not run.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { renderMarkdown, type Report } from "./lib/perf-report.ts";
import { measure } from "./lib/perf-run.ts";

const { values } = parseArgs({
  options: {
    label: { type: "string" },
    out: {
      type: "string",
      default: fileURLToPath(new URL("../../../docs/ops/performance", import.meta.url)),
    },
    runs: { type: "string", default: "100" },
    previous: { type: "string" },
  },
});
const runs = Number(values.runs);
const url = process.env["DATABASE_URL"];
if (!values.label || !url || !Number.isInteger(runs) || runs < 20) {
  console.error(
    'Usage: DATABASE_URL=… measure-api.ts --label "<where>" [--out dir] [--runs ≥20] [--previous file]',
  );
  process.exit(2);
}
try {
  const report = await measure({ databaseUrl: url, label: values.label, runs, warmup: 3, log: console.log });
  mkdirSync(values.out, { recursive: true });
  // By default the newest report already in the folder (the names start with the run's time).
  const last = readdirSync(values.out)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .at(-1);
  const file = values.previous ?? (last ? path.join(values.out, last) : undefined);
  const previous = file ? (JSON.parse(readFileSync(file, "utf8")) as Report) : undefined;
  const name = path.join(values.out, report.startedAt.slice(0, 16).replace(/[-:]/g, ""));
  writeFileSync(`${name}.json`, `${JSON.stringify(report)}\n`);
  writeFileSync(`${name}.md`, renderMarkdown(report, previous));
  console.log(`${name}.md`);
  process.exitCode = report.scenarios.every((s) => s.pass) ? 0 : 1;
} catch (error) {
  console.error(`measure-api: ${(error as Error).message}`);
  process.exitCode = 2;
}
