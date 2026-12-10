// PRC-02: a decision-log file added or changed in a PR that records «Рішення власника» and names a requirement must
// change that requirement's source in the same PR, link a follow-up (#N) or say «без змін вимоги».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditDecisions, parseDecisionArgs } from '../lib/decision-audit.mjs';

const LOG = 'docs/decisions/log/2026-12-10-x.md';
const SRC = 'docs/requirements/acc/ACC-04.md';
const sources = { 'ACC-04': SRC, 'NFR-07': 'docs/requirements/nfr/NFR-07.md' };
const decision = (tail = '') => `# Рішення\n\n- Рішення власника (2026-12-10): так, ACC-04 змінити. ${tail}\n`;
const run = (text, changed) => auditDecisions({ logs: [{ path: LOG, text }], changed: new Set(changed), sources });

test('adds-and-changes-source: ok', () => {
  assert.deepEqual(run(decision(), [LOG, SRC]), []);
});

test('adds-with-follow-up: ok', () => {
  assert.deepEqual(run(decision('Окремий PR: #1234.'), [LOG]), []);
});

test('adds-with-«без змін вимоги»: ok', () => {
  assert.deepEqual(run(decision('Без змін вимоги.'), [LOG]), []);
});

test('adds-without-anything: fails and names the ID and the log file', () => {
  const v = run(decision(), [LOG]);
  assert.equal(v.length, 1);
  assert.match(v[0], /ACC-04/);
  assert.match(v[0], /2026-12-10-x\.md/);
  assert.match(v[0], /Рішення власника/);
});

test('old-untouched-log: ignored (not in the diff, so never passed in)', () => {
  assert.deepEqual(auditDecisions({ logs: [], changed: new Set([SRC]), sources }), []);
});

test('no requirement ID, no «Рішення власника», or unknown ID: ignored', () => {
  assert.deepEqual(run('- Рішення власника (2026-12-10): так.\n', [LOG]), []);
  assert.deepEqual(run('- Рішення ведучого: ACC-04.\n', [LOG]), []);
  assert.deepEqual(run('- Рішення власника: ABC-99.\n', [LOG]), []);
});

test('follow-up in another entry does not excuse this one', () => {
  const text = `${decision()}- Рішення власника (2026-12-10): NFR-07, #12.\n`;
  const v = run(text, [LOG]);
  assert.equal(v.length, 1);
  assert.match(v[0], /ACC-04/);
});

test('parseDecisionArgs: base ref', () => {
  assert.equal(parseDecisionArgs(['--check-decisions', 'origin/main']).base, 'origin/main');
});
