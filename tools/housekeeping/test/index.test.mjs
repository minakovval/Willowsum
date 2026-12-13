// Створено: 2026-12-12
// Security tests of the delete path of tools/housekeeping/index.mjs (PRC-02) with a fake `gh` on PATH: fixture routes
// in, every call logged; unknown route → error (so a missed re-check fails closed instead of passing silently).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const INDEX = fileURLToPath(new URL('../index.mjs', import.meta.url));
const OLD = '2026-01-01T00:00:00Z';
const R = 'repos/o/r';
const enc = (s) => encodeURIComponent(s);

const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const fx = JSON.parse(fs.readFileSync(process.env.FAKE_GH_FIXTURE, 'utf8'));
const a = process.argv.slice(2); // api ...
let method = 'GET'; let slurp = false; let ep = null;
for (let i = 1; i < a.length; i++) {
  if (a[i] === '-X') { method = a[++i]; continue; }
  if (a[i] === '--slurp') { slurp = true; continue; }
  if (a[i].startsWith('-')) continue;
  ep = a[i];
}
fs.appendFileSync(process.env.FAKE_GH_LOG, method + ' ' + ep + '\\n');
if (method === 'DELETE') { if (fx.deleteError) { process.stderr.write('HTTP 422'); process.exit(1); } process.exit(0); }
if (!(ep in fx.routes) || (fx.routes[ep] && fx.routes[ep].__error)) { process.stderr.write('HTTP 500 ' + ep); process.exit(1); }
const v = fx.routes[ep];
process.stdout.write(JSON.stringify(slurp ? [v] : v));
`;

// One repo fixture: branches [{ name, sha, protected, aheadBy, committedAt, closedPrs, recheck }], openPrs, overrides.
function fixture(branches, { openPrs = [], routes = {}, deleteError = false } = {}) {
  const r = {
    [R]: { default_branch: 'main', full_name: 'o/r' },
    [`${R}/branches?per_page=100`]: branches.map((b) => ({ name: b.name, commit: { sha: b.sha }, protected: b.protected ?? false })),
    [`${R}/pulls?state=open&per_page=100`]: openPrs,
  };
  for (const b of branches) {
    r[`${R}/compare/main...${b.sha}?per_page=1`] = { ahead_by: b.aheadBy ?? 0 };
    r[`${R}/commits/${b.sha}`] = { commit: { committer: { date: b.committedAt ?? OLD } } };
    r[`${R}/pulls?head=${enc(`o:${b.name}`)}&state=closed&per_page=100`] = b.closedPrs ?? [];
    r[`${R}/branches/${enc(b.name)}`] = b.recheck ?? { name: b.name, commit: { sha: b.sha }, protected: b.protected ?? false };
    r[`${R}/pulls?state=open&head=${enc(`o:${b.name}`)}&per_page=100`] = b.recheckOpen ?? [];
    r[`${R}/pulls?state=open&base=${enc(b.name)}&per_page=100`] = b.recheckOpenBase ?? [];
  }
  return { routes: { ...r, ...routes }, deleteError };
}

function run(fx, mode = '--delete') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-gh-'));
  fs.writeFileSync(path.join(dir, 'gh'), FAKE_GH, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'fx.json'), JSON.stringify(fx));
  const log = path.join(dir, 'log');
  fs.writeFileSync(log, '');
  const p = spawnSync(process.execPath, [INDEX, '--branches', mode], {
    encoding: 'utf8',
    env: { PATH: `${dir}${path.delimiter}${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', GH_TOKEN: 'fake',
      FAKE_GH_FIXTURE: path.join(dir, 'fx.json'), FAKE_GH_LOG: log },
  });
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  fs.rmSync(dir, { recursive: true });
  const deleted = calls.filter((c) => c.startsWith('DELETE ')).map((c) => decodeURIComponent(c.split('/git/refs/heads/')[1]));
  return { code: p.status, out: p.stdout, deleted };
}

const pr = (head, baseRef = 'main') => ({ head: { ref: head, repo: { full_name: 'o/r' } }, base: { ref: baseRef, repo: { full_name: 'o/r' } } });

test('delete: a fully merged old branch is deleted (control)', () => {
  const r = run(fixture([{ name: 'claude/done', sha: 'a1' }]));
  assert.deepEqual(r.deleted, ['claude/done']);
  assert.equal(r.code, 0);
});

test('delete: main, the default branch and release/hotfix are never deleted, whatever the API says', () => {
  const r = run(fixture(['main', 'release/1', 'hotfix-2', 'gh-pages', 'master'].map((name, i) => ({ name, sha: `m${i}` }))));
  assert.deepEqual(r.deleted, []);
});

test('delete: a protected branch is never deleted; unknown protection is kept', () => {
  const r = run(fixture([{ name: 'p', sha: 'p1', protected: true }],
    { routes: { [`${R}/branches?per_page=100`]: [{ name: 'p', commit: { sha: 'p1' }, protected: true }, { name: 'u', commit: { sha: 'u1' } }] } }));
  assert.deepEqual(r.deleted, []);
});

test('delete: a branch with an open PR is never deleted', () => {
  const r = run(fixture([{ name: 'claude/wip', sha: 'w1' }], { openPrs: [pr('claude/wip')] }));
  assert.deepEqual(r.deleted, []);
});

test('delete: unmerged commits without a merged PR at the head are kept', () => {
  const r = run(fixture([{ name: 'claude/work', sha: 'k1', aheadBy: 3, closedPrs: [{ merged_at: null, head: { sha: 'k1' }, base: { ref: 'main' } }] }]));
  assert.deepEqual(r.deleted, []);
});

test('delete: a too-new branch is kept', () => {
  const r = run(fixture([{ name: 'claude/new', sha: 'n1', committedAt: new Date().toISOString() }]));
  assert.deepEqual(r.deleted, []);
});

test('delete re-check (TOCTOU): branch moved to another commit after listing → not deleted, run fails', () => {
  const r = run(fixture([{ name: 'claude/moved', sha: 'a1', recheck: { commit: { sha: 'b2' }, protected: false } }]));
  assert.deepEqual(r.deleted, []);
  assert.equal(r.code, 1);
  assert.match(r.out, /NOT deleted/);
});

test('delete re-check (TOCTOU): branch became protected after listing → not deleted', () => {
  const r = run(fixture([{ name: 'claude/prot', sha: 'a1', recheck: { commit: { sha: 'a1' }, protected: true } }]));
  assert.deepEqual(r.deleted, []);
  assert.equal(r.code, 1);
});

test('delete re-check (TOCTOU): PR opened after listing → not deleted', () => {
  const r = run(fixture([{ name: 'claude/reopened', sha: 'a1', recheckOpen: [pr('claude/reopened')] }]));
  assert.deepEqual(r.deleted, []);
  assert.equal(r.code, 1);
});

test('fail closed: open-PR list API error → no deletion at all, run fails', () => {
  const r = run(fixture([{ name: 'claude/done', sha: 'a1' }], { routes: { [`${R}/pulls?state=open&per_page=100`]: { __error: true } } }));
  assert.deepEqual(r.deleted, []);
  assert.equal(r.code, 1);
});

test('fail closed: branch list API error → no deletion, run fails', () => {
  const r = run(fixture([{ name: 'claude/done', sha: 'a1' }], { routes: { [`${R}/branches?per_page=100`]: { __error: true } } }));
  assert.deepEqual(r.deleted, []);
  assert.equal(r.code, 1);
});

test('fail closed: compare / commit API error → branch kept', () => {
  const r = run(fixture([{ name: 'claude/c', sha: 'c1' }, { name: 'claude/d', sha: 'd1' }],
    { routes: { [`${R}/compare/main...c1?per_page=1`]: { __error: true }, [`${R}/commits/d1`]: { __error: true } } }));
  assert.deepEqual(r.deleted, []);
});

test('fail closed: re-check API error → not deleted, run fails', () => {
  const r = run(fixture([{ name: 'claude/x', sha: 'a1' }], { routes: { [`${R}/branches/${enc('claude/x')}`]: { __error: true } } }));
  assert.deepEqual(r.deleted, []);
  assert.equal(r.code, 1);
});

test('list mode never deletes', () => {
  const r = run(fixture([{ name: 'claude/done', sha: 'a1' }]), '--list');
  assert.deepEqual(r.deleted, []);
  assert.match(r.out, /claude\/done/);
});

// Security review of PR #1674, B1 and B2: stacked-PR base and a PR merged into a non-default branch.
test('B1: a branch that is the base of an open PR (stacked PR) is never deleted', () => {
  const r = run(fixture([{ name: 'claude/stack-base', sha: 'a1' }], { openPrs: [pr('claude/stack-top', 'claude/stack-base')] }));
  assert.deepEqual(r.deleted, []);
});

test('B1 re-check: a PR based on the branch opened after listing → not deleted', () => {
  const r = run(fixture([{ name: 'claude/stack-base', sha: 'a1', recheckOpenBase: [pr('claude/stack-top', 'claude/stack-base')] }]));
  assert.deepEqual(r.deleted, []);
});

test('B2: a PR merged at the head into a non-default branch does not make unmerged work stale', () => {
  const r = run(fixture([{ name: 'claude/into-feature', sha: 'f1', aheadBy: 5,
    closedPrs: [{ merged_at: '2026-02-01T00:00:00Z', head: { sha: 'f1' }, base: { ref: 'claude/feature' } }] }]));
  assert.deepEqual(r.deleted, []);
});

test('squash-merged into main at the same head is deleted (control for B2)', () => {
  const r = run(fixture([{ name: 'claude/squashed', sha: 's1', aheadBy: 5,
    closedPrs: [{ merged_at: '2026-02-01T00:00:00Z', head: { sha: 's1' }, base: { ref: 'main' } }] }]));
  assert.deepEqual(r.deleted, ['claude/squashed']);
});
