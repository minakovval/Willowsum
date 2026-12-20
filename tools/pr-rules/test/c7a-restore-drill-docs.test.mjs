// Release cloud C7a, part 1 (CICD-07@cloud FR 3, NFR-16@cloud FR 6, FR 8): the documents around the weekly restore drill
// on the server: the README describes the steps, the limits and what is left; the decision log is the author's, not the owner's.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const read = (rel) => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8');

test('CICD-07@cloud FR 3: the README of the backup folder describes the drill, its limits and what part 2 still owes', () => {
  const t = read('infra/server/backup/README.md');
  const section = t.slice(t.indexOf('## Weekly restore drill'));
  assert.ok(section.length > 200, 'the section is missing');
  for (const word of ['same server', 'Q-068', '6 hours', '--network none', 'RPO', 'RTO', 'destroyed on every exit', 'WS_DRILL_IMAGE', 'part 2']) {
    assert.ok(section.includes(word), word);
  }
});

test('NFR-16@cloud FR 8: the decision log of the drill records the author’s choices only', () => {
  const t = read('docs/decisions/log/2026-12-20-c7a-restore-drill.md');
  assert.match(t, /^Рішення автора /m);
  assert.doesNotMatch(t, /^.*Рішення власника/m);
  assert.doesNotMatch(t, /Схвалюю|Approved/);
});

test('CICD-07@cloud FR 3: the env example has the drill image placeholder, no real value', () => {
  const t = read('infra/server/backup/backup.env.example');
  assert.match(t, /^WS_DRILL_IMAGE=$/m);
});
