import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate, modelLine, sizeLine } from '../lib/merge-ready.mjs';

const A = 'a'.repeat(40);
const OWNER = { login: 'owner' };
const NEW = '2026-12-10T00:00:00Z';
const rv = (id, body) => ({ id, commit_id: A, body, submitted_at: `2026-12-1${id}T10:00:00Z`, state: 'COMMENTED', user: OWNER });

test('sec: a model name that only mentions opus is not Opus', () => {
  for (const m of ['sonnet (not opus)', 'claude-sonnet-5, opus-checked', 'haiku opus']) {
    assert.equal(modelLine([rv(2, `Model: ${m}\nSecurity verdict: Ready`)], ['money'], NEW).ok, false, m);
  }
  for (const m of ['opus', 'Claude Opus 4.7', 'claude-opus-4-7']) {
    assert.equal(modelLine([rv(2, `Model: ${m}\nSecurity verdict: Ready`)], ['money'], NEW).ok, true, m);
  }
});

test('sec: indented code or a second Model line cannot supply the model', () => {
  assert.equal(modelLine([rv(2, '    Model: opus\nModel: sonnet\nSecurity verdict: Ready')], ['money'], NEW).ok, false);
  assert.equal(modelLine([rv(2, 'Model: sonnet\nModel: opus\nSecurity verdict: Ready')], ['money'], NEW).ok, false);
});

test('sec: files beyond the API limit (unlisted) are model-checked', async () => {
  const files = Array.from({ length: 3000 }, (_, i) => ({ filename: `docs/x${i}.md` }));
  const gh = async (args) => {
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify({ head: { sha: A }, base: { repo: { owner: OWNER } }, labels: [], body: '', mergeable_state: 'clean', additions: 1, deletions: 0, created_at: NEW });
    if (p.includes('/reviews')) return JSON.stringify([[rv(1, 'Verdict: Ready'), rv(2, 'Model: sonnet\nSecurity verdict: Ready')]]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: [{ name: 'web', status: 'completed', conclusion: 'success' }] }]);
    if (p.includes('/compare/')) return JSON.stringify({ files: [] });
    if (p.includes('/files')) return JSON.stringify([files]);
    if (p.includes('/comments')) return JSON.stringify([[]]);
    throw new Error(`unexpected ${p}`);
  };
  const r = await evaluate(5, { gh, sleep: async () => {} });
  assert.ok(r.lines.some((l) => /^FAIL model/.test(l)), 'model check must run and fail for unlisted files');
});

test('sec: guards that already hold', () => {
  assert.equal(sizeLine([{ filename: 'apps/web/a.ts', additions: 900, deletions: 0 }, { filename: 'docs/b.md', additions: 0, deletions: 0 }], ['size-exception'], { owner: 'Owner', actor: 'owner' }).ok, false);
  assert.equal(sizeLine([{ filename: 'apps/web/a.ts', additions: 900, deletions: 0 }, { filename: 'docs/b.md', additions: 0, deletions: 0 }], ['size-exception'], { owner: undefined, actor: undefined }).ok, false);
  assert.equal(sizeLine([{ filename: 'apps/web/a.ts', additions: 900, deletions: 0 }, { filename: 'docs/b.md', additions: 0, deletions: 0 }], ['size-exception'], { owner: 'o', actor: 'o[bot]' }).ok, false);
  assert.equal(modelLine([rv(2, 'Model: opus\nSecurity verdict: Ready')], ['money'], '').ok, false);
});
