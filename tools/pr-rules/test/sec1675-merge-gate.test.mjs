// Створено: 2026-12-12 · Оновлено: 2026-12-12
// sec1675 (security review of PR #1675): every event that can turn a green gate red re-runs it; a PR without a
// `draft` field is evaluated, not passed as a draft.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { evaluateGate } from '../lib/merge-gate.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const HEAD = 'a'.repeat(40);

test('sec1675: a PR body edit (owner-decision line) and an edited review re-run merge-gate', () => {
  const y = fs.readFileSync(path.join(ROOT, '.github/workflows/merge-gate.yml'), 'utf8');
  const types = (event) => new RegExp(`^ {2}${event}:\\n {4}types: \\[([^\\]]*)\\]`, 'm').exec(y)?.[1].split(/,\s*/) ?? [];
  for (const t of ['opened', 'synchronize', 'reopened', 'edited', 'labeled', 'unlabeled', 'ready_for_review']) assert.ok(types('pull_request').includes(t), `pull_request: ${t}`);
  for (const t of ['submitted', 'edited', 'dismissed']) assert.ok(types('pull_request_review').includes(t), `pull_request_review: ${t}`);
});

test('sec1675: a PR answer without the draft field is evaluated (no verdict → red), never passed as a draft', async () => {
  const pr = { head: { sha: HEAD }, labels: [], body: '', created_at: '2026-12-11T00:00:00Z', base: { repo: { owner: { login: 'owner' } } } };
  const gh = async ([p]) => {
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify(pr);
    if (p.includes('/reviews')) return JSON.stringify([[]]);
    if (p.includes('/files')) return JSON.stringify([[{ filename: 'apps/web/a.ts', additions: 1, deletions: 0 }]]);
    throw new Error(`unexpected ${p}`);
  };
  const r = await evaluateGate(7, { gh });
  assert.equal(r.state, 'notready');
});
