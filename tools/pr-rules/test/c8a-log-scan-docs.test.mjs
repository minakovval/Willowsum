// Створено: 2026-12-20 · Оновлено: 2026-12-20
// C8a (CICD-07@cloud FR 7, FR 8; ARC-09@cloud FR 4): the docs of the log rotation and the weekly scan. They live here, not
// in tools/infra-check, because the infra job reads nothing under docs/ (ci-paths.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('CICD-07@cloud FR 8: the README of the logs states the 30 days, the size cap and the read-back check, and matches the journald file', () => {
  const readme = read('infra/server/logs/README.md');
  const conf = read('infra/server/logs/journald-willowsum.conf');
  for (const key of ['MaxRetentionSec=30day', 'SystemMaxUse=1G']) {
    assert.ok(conf.includes(key), key);
    assert.ok(readme.includes(key), `README names ${key}`);
  }
  assert.match(readme, /systemd-analyze cat-config/);
});

test('CICD-07@cloud FR 7: the README names the timer, the closed finding format and says a value is never printed', () => {
  const readme = read('infra/server/logs/README.md');
  assert.match(readme, /willowsum-log-scan\.timer/);
  assert.match(readme, /logpii=<field>:<detector>/);
  assert.match(readme, /never a value/);
});

test('CICD-07@cloud FR 7: the sources list the tests of C8a in «Перевіряється» of both requirements', () => {
  const cicd = read('docs/requirements/cicd/CICD-07.md');
  const arc = read('docs/requirements/arc/ARC-09.md');
  for (const f of ['tools/infra-check/test/server-logs.test.mjs', 'apps/api/scripts/lib/log-scan.test.ts']) {
    assert.ok(cicd.includes(f), `CICD-07 lists ${f}`);
    assert.ok(arc.includes(f), `ARC-09 lists ${f}`);
  }
});
