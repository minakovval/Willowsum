#!/usr/bin/env node
// DS-24@ui-base FR 4, 5 (ui-base R7): `node tools/ui-guards/index.mjs` checks apps/web/src against baseline.json.
//   --update           shrinks the baseline to the current state (refuses when anything is above it)
//   --init             writes the first baseline (only when there is none)
//   --against <file>   also fails when baseline.json has more than that file (the baseline of the base branch)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compare, growth, scan, shrink } from "./lib.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "../../..");
const BASELINE = join(ROOT, "tools/ui-guards/baseline.json");
const read = (p) => JSON.parse(readFileSync(p, "utf8")).violations;
const write = (counts) =>
  writeFileSync(BASELINE, `${JSON.stringify({ comment: "DS-24 FR 5: only shrinks; key = rule | file | selector", violations: counts }, null, 2)}\n`);

const args = process.argv.slice(2);
const violations = await scan(join(ROOT, "apps/web/src"), ROOT);
const total = violations.length;

if (args.includes("--init")) {
  if (existsSync(BASELINE)) (console.error("baseline.json exists; the baseline is never rebuilt, only shrunk (--update)"), process.exit(1));
  const counts = {};
  for (const v of violations) counts[v.key] = (counts[v.key] ?? 0) + 1;
  write(Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))));
  console.log(`baseline written: ${total} violations`);
  process.exit(0);
}

const baseline = read(BASELINE);
if (args.includes("--update")) {
  try {
    write(shrink(violations, baseline));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  console.log(`baseline shrunk to ${total} violations`);
  process.exit(0);
}

let failed = false;
const against = args.indexOf("--against");
if (against >= 0) {
  // The base branch has no baseline yet (the PR that introduces it): nothing to compare.
  const grown = growth(baseline, read(args[against + 1]) ?? baseline);
  for (const k of grown) console.error(`baseline.json grew (never allowed): ${k}`);
  failed ||= grown.length > 0;
}
const { grew, shrunk } = compare(violations, baseline);
for (const g of grew) console.error(`NEW ${g}`);
for (const s of shrunk) console.error(`SHRUNK ${s.key}: ${s.from} -> ${s.to}`);
if (shrunk.length) console.error("Violations were removed: shrink the baseline with `node tools/ui-guards/index.mjs --update` and commit it.");
failed ||= grew.length > 0 || shrunk.length > 0;
console.log(`ui-guards: ${total} violations, baseline ${Object.values(baseline).reduce((a, b) => a + b, 0)}`);
process.exit(failed ? 1 : 0);
