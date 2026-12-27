// Turns downloaded CI logs into the recorded seconds per file: the Playwright list reporter (summed per spec) or
// vitest (the line of each file). Several logs add up (the integration shards). Usage:
//   node tools/test-balance/times.mjs e2e.log > apps/web/e2e/spec-seconds.json
//   node tools/test-balance/times.mjs int1.log … int5.log > apps/api/test/file-seconds.json
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

// eslint-disable-next-line no-control-regex -- the colour codes of the log
const ANSI = /\x1b\[[0-9;]*m/g;
const UNIT = { ms: 0.001, s: 1, m: 60 };
// «✓  12 [chromium] › e2e/a.spec.ts:38:3 › title (3.8s)»
const PLAYWRIGHT = /[✓✘]\s+\d+ \[[\w-]+\] › (?:e2e\/)?(\S+?\.spec\.ts):\d+:\d+ ›.*\((\d+(?:\.\d+)?)(ms|s|m)\)\s*$/;
// « ✓ test/a.it.test.ts (39 tests) 93142ms»
const VITEST = /[✓❯×]\s+((?:src|test)\/\S+?\.test\.ts) \([^)]*\)\s+(\d+(?:\.\d+)?)(ms)\s*$/;

/** file → whole seconds (at least 1), keys sorted. */
export function secondsFrom(logs) {
  const sums = new Map();
  for (const line of logs.join('\n').split(/\r?\n/)) {
    const clean = line.replace(ANSI, '');
    const m = PLAYWRIGHT.exec(clean) ?? VITEST.exec(clean);
    if (m) sums.set(m[1], (sums.get(m[1]) ?? 0) + Number(m[2]) * UNIT[m[3]]);
  }
  return Object.fromEntries([...sums.keys()].sort().map((f) => [f, Math.max(1, Math.round(sums.get(f)))]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const seconds = secondsFrom(process.argv.slice(2).map((f) => fs.readFileSync(f, 'utf8')));
  if (!Object.keys(seconds).length) {
    console.error('No test times in the logs. Usage: node tools/test-balance/times.mjs <log…>');
    process.exit(2);
  }
  console.log(JSON.stringify(seconds, null, 2));
}
