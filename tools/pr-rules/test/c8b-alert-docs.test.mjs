// Створено: 2026-12-20 · Оновлено: 2026-12-20
// C8b (CICD-09@cloud FR 1; CICD-07@cloud FR 6): the docs say which failures reach the owner as a letter and what is not
// done. In pr-rules, not infra-check, because the infra job reads nothing under docs/ (ci-paths.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const KINDS = ['migration-failed', 'deploy-failed', 'rolled-back', 'rollback-failed', 'give-up', 'give-up-open', 'watch-blind'];

test('CICD-09@cloud FR 1: the runbook lists the failures that send a letter and says the hook sends no free text', () => {
  const doc = read('docs/ops/incidents.md');
  for (const kind of KINDS) assert.ok(doc.includes(`\`${kind}\``), kind);
  assert.match(doc, /alert-hook/);
  assert.match(doc, /лише\s+вид\s+події\s+і\s+тег\s+випуску/);
});

test('CICD-07@cloud FR 6: the backup README no longer says the hook is unwired and names the hook and the script', () => {
  const doc = read('infra/server/backup/README.md');
  assert.doesNotMatch(doc, /is not wired to `alert-send`/);
  assert.match(doc, /infra\/server\/alert-hook/);
  assert.match(doc, /apps\/api\/scripts\/lib\/ops-alert\.ts/);
});

test('CICD-09@cloud FR 1: the kinds in the runbook are those of the letter', () => {
  const lib = [...read('apps/api/scripts/lib/ops-alert.ts').matchAll(/^\s+"([a-z-]+)":/gm)].map((m) => m[1]).sort();
  assert.deepEqual(lib, [...KINDS].sort());
});

test('CICD-09@cloud FR 1: the daily integrity check of the journal already sends its own letter (FIN-04 FR 10), so no second kind is added', () => {
  const doc = read('docs/ops/incidents.md');
  assert.match(doc, /щоденна\s+перевірка\s+цілісності\s+журналу\s+проводок/i);
});
