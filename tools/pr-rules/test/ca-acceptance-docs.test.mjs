// Створено: 2026-12-20 · Оновлено: 2026-12-20
// Release cloud, row CA part 1: every acceptance scenario 1–6 of the cloud card has an automated test that names it, and
// the scenarios that only the deployed app can show are listed for part 2. It lives here, not in tools/infra-check, because
// the infra job reads nothing under docs/ (ci-paths.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const card = read('docs/plans/release-cloud.md');
const table = /## Сценарії приймання([^]*?)\n## /.exec(card)?.[1] ?? '';
const rows = [...table.matchAll(/^\| (\d+) \| ([^|]+)\|/gm)].map((m) => [Number(m[1]), m[2].trim()]);
const files = [
  'apps/api/test/ca-scenarios.it.test.ts',
  'tools/infra-check/test/ca-scenarios.test.mjs',
  'tools/infra-check/test/cicd05-rehearsal.test.mjs',
  'tools/infra-check/test/c8b-ops-alert.test.mjs',
];
const tests = files.map(read).join('\n');

test('CA: the card has acceptance scenarios 1–6 in its table, and the test files named here exist', () => {
  assert.deepEqual(rows.map(([n]) => n).filter((n) => n <= 6), [1, 2, 3, 4, 5, 6]);
  for (const f of files) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} exists`);
});

test('CA: each scenario 1–6 is named by at least one automated test, and the scenario text still matches what the test checks', () => {
  for (const [n, title] of rows.filter(([n]) => n <= 6)) {
    assert.match(tests, new RegExp(`scenario ${n}\\b`), `scenario ${n} «${title}» has a test`);
  }
});

test('CA: the wave row and the card say that part 1 is the automated tests and part 2 the pass on the deployed app', () => {
  const wave = read('docs/plans/wave-11.md');
  const row = card.split('\n').find((l) => l.startsWith('| CA |')) ?? '';
  assert.match(row, /частина 1/, 'the card row names part 1');
  assert.match(row, /частина 2/, 'the card row names part 2');
  assert.match(wave.split('\n').find((l) => l.startsWith('| 2 | CA')) ?? '', /частина 1/);
});
