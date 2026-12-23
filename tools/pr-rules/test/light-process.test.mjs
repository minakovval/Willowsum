// Створено: 2026-12-23 · Оновлено: 2026-12-23
// Light process until the first server launch (owner, 2026-12-23, docs/decisions/log/2026-12-23-owner-light-process.md):
// the import category, a light PR's Ready on an earlier commit of the PR, and which changes run the e2e specs on a PR.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { jobsToRun } from '../lib/ci-paths.mjs';
import { evaluate as dailyEvaluate } from '../lib/daily.mjs';
import { selectE2e } from '../lib/e2e-select.mjs';
import { isLightPr } from '../lib/light.mjs';
import { evaluateGate } from '../lib/merge-gate.mjs';
import { MODEL_CHECKED_CATEGORIES, earlierCommits, evaluate, syncConfirm } from '../lib/merge-ready.mjs';
import { categoriesOf } from '../lib/paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('import, bulk actions and data erasure take the full process', () => {
  for (const m of ['import-sessions', 'import-recipes', 'file-parsers']) assert.deepEqual(categoriesOf(`apps/api/src/modules/${m}/index.ts`), ['import']);
  assert.deepEqual(categoriesOf('apps/api/src/modules/bulk-actions/index.ts'), ['money']);
  assert.deepEqual(categoriesOf('apps/api/src/modules/data-erasure/index.ts'), ['schema']);
  assert.ok(MODEL_CHECKED_CATEGORIES.includes('import'));
});

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const FOREIGN = 'c'.repeat(40);
const review = (id, commit, body) => ({ id, commit_id: commit, body, submitted_at: `2026-12-23T1${id}:00:00Z`, state: 'COMMENTED', user: { login: 'owner' } });

function world({ reviews = [review(1, OLD, 'Verdict: Ready')], files = ['apps/web/src/pages/a.ts'], labels = [], commits = [OLD, HEAD], count, body = '' } = {}) {
  const pr = { head: { sha: HEAD }, labels: labels.map((name) => ({ name })), body, draft: false, commits: count ?? commits?.length, changed_files: files.length, created_at: '2026-12-23T00:00:00Z', base: { repo: { owner: { login: 'owner' } } }, mergeable_state: 'clean' };
  return async (args) => {
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify(pr);
    if (p.includes('/pulls/') && p.includes('/commits')) {
      if (commits === null) throw new Error('HTTP 500');
      return JSON.stringify([commits.map((sha) => ({ sha }))]);
    }
    if (p.includes('/reviews')) return JSON.stringify([reviews]);
    if (p.includes('/pulls/') && p.includes('/files')) return JSON.stringify([files.map((filename) => ({ filename, additions: 1, deletions: 0 }))]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: ['web', 'requirements'].map((name, id) => ({ id, name, status: 'completed', conclusion: 'success' })) }]);
    if (p.includes('/compare/')) return JSON.stringify({ files: [] });
    if (p.includes('/comments')) return JSON.stringify([[]]);
    throw new Error(`unexpected ${p}`);
  };
}
const gate = async (o) => (await evaluateGate(7, { gh: world(o) })).state;
const ready = async (o) => (await evaluate(7, { gh: world(o), sleep: async () => {} })).ready;

test('light PR: Ready on an earlier commit of the PR is accepted by merge-gate and merge-ready', async () => {
  assert.equal(await gate(), 'ready');
  assert.equal(await ready(), true);
});

for (const [name, o] of [
  ['a commit that is not in the PR (rewritten history)', { reviews: [review(1, FOREIGN, 'Verdict: Ready')] }],
  ['an unreadable commit list', { commits: null }],
  ['a truncated commit list', { count: 3 }],
  ['a commit list without the head', { commits: [OLD] }],
  ['250 commits (the API stops there)', { commits: [OLD, HEAD, ...Array.from({ length: 248 }, (_, i) => String(i).padStart(40, '0'))] }],
  ['a later «Changes requested»', { reviews: [review(1, OLD, 'Verdict: Ready'), review(2, OLD, 'Verdict: Changes requested')] }],
  ['a sensitive label', { labels: ['sensitive'] }],
  ['sensitive files without the label', { files: ['apps/api/src/modules/import-sessions/index.ts'], reviews: [review(1, OLD, 'Verdict: Ready'), review(2, HEAD, 'Security verdict: Ready')] }],
  ['the owner-decision label', { labels: ['owner-decision'], body: 'Рішення власника (2026-12-23): «так»' }],
  ['rule files without the label', { files: ['AGENTS.md'], body: 'Рішення власника (2026-12-23): «так»' }],
]) {
  test(`exact head still required or refused: ${name}`, async () => {
    assert.equal(await gate(o), 'notready');
    assert.equal(await ready(o), false);
  });
}

test('«Changes requested», then a newer Ready on an earlier commit: accepted', async () => {
  assert.equal(await gate({ reviews: [review(1, OLD, 'Verdict: Changes requested'), review(2, OLD, 'Verdict: Ready')] }), 'ready');
});

const CR = 'Verdict: Changes requested';
for (const [name, reviews, commits, accepted] of [
  ['CR on B, then a later-submitted Ready on A', [review(1, HEAD, CR), review(2, OLD, 'Verdict: Ready')], [OLD, HEAD], false],
  ['CR on a commit that is not in the PR, then Ready on A', [review(1, FOREIGN, CR), review(2, OLD, 'Verdict: Ready')], [OLD, HEAD], false],
  ['CR on A, then Ready on A, head B', [review(1, OLD, CR), review(2, OLD, 'Verdict: Ready')], [OLD, HEAD], true],
  ['CR on A, Ready on B, head C', [review(1, OLD, CR), review(2, FOREIGN, 'Verdict: Ready')], [OLD, FOREIGN, HEAD], true],
]) {
  test(`${name}: ${accepted ? 'accepted' : 'refused'} by merge-gate, merge-ready and the daily check`, async () => {
    assert.equal(await gate({ reviews, commits }), accepted ? 'ready' : 'notready');
    assert.equal(await ready({ reviews, commits }), accepted);
    assert.equal(!/коміти після рецензії/.test(daily({ reviews, commits })), accepted);
  });
}

test('isLightPr: a screen is light; a truncated file list or a sensitive base map is not', () => {
  const files = [{ filename: 'apps/web/src/App.tsx' }];
  assert.equal(isLightPr({ files }), true);
  assert.equal(isLightPr({ files, truncated: true }), false);
  assert.equal(isLightPr({ files, baseMap: { sensitive: true, categories: ['money'], files: {} } }), false);
});

test('earlierCommits refuses when changed_files exceeds the listed files', async () => {
  const context = (changed_files) => ({ pr: { commits: 2, changed_files }, head: HEAD, labels: [], prFileObjs: [{ filename: 'apps/web/src/App.tsx' }], reviews: [review(1, OLD, 'Verdict: Ready')] });
  assert.deepEqual(await earlierCommits(world(), 7, context(1)), [OLD, HEAD]);
  assert.equal(await earlierCommits(world(), 7, context(2)), null);
});

test('light PR after a sync needs no confirmation: nothing posted', async () => {
  const git = () => assert.fail('no git call');
  const r = await syncConfirm(7, { gh: world(), git, fetch: false });
  assert.equal(r.posted, 0);
  assert.match(r.lines[0], /no confirmation needed/);
});

const daily = (over) => {
  const files = over.files ?? ['apps/web/src/pages/a.ts'];
  const run = (name, conclusion, id) => ({ id, name, status: 'completed', conclusion, completed_at: '2026-12-23T10:00:00Z', started_at: '2026-12-23T09:00:00Z' });
  const pr = {
    number: 7, merged_at: '2026-12-23T23:00:00Z', head_sha: HEAD, labels: over.labels ?? [], body: '',
    files: files.map((filename) => ({ filename, patch: '+x' })),
    reviews: over.reviews?.map((r) => ({ ...r, user: 'owner' })) ?? [{ id: 1, user: 'owner', state: 'COMMENTED', commit_id: OLD, submitted_at: '2026-12-23T11:00:00Z', body: 'Verdict: Ready' }, ...(over.security ? [{ id: 2, user: 'owner', state: 'COMMENTED', commit_id: HEAD, submitted_at: '2026-12-23T11:00:00Z', body: 'Security verdict: Ready' }] : [])],
    commits: 'commits' in over ? over.commits : [OLD, HEAD],
    requiredJobs: ['e2e'], checkRuns: [run('e2e', over.e2e ?? 'success', 1)],
  };
  return dailyEvaluate({ now: '2026-12-24T00:00:00Z', owner: 'owner', window: {}, pulls: [pr] }).findings.map((f) => f.message).join('\n');
};

test('daily check: the same rule for an earlier Ready', () => {
  assert.equal(daily({}), '');
  assert.match(daily({ commits: null }), /коміти після рецензії/);
  assert.match(daily({ commits: [HEAD] }), /коміти після рецензії/);
  assert.match(daily({ labels: ['sensitive'], security: true }), /коміти після рецензії/);
  assert.match(daily({ files: ['apps/api/src/modules/ledger/x.ts'], security: true }), /коміти після рецензії/);
});

test('daily check agrees with the e2e selection', () => {
  assert.equal(daily({ e2e: 'skipped', files: ['apps/web/src/planning/BudgetPage.tsx'] }), '');
  assert.match(daily({ e2e: 'skipped', security: true, files: ['apps/api/src/modules/import-sessions/index.ts'] }), /e2e: skipped/);
  assert.match(daily({ e2e: 'skipped', files: ['apps/web/src/import/FilesStep.tsx'] }), /e2e: skipped/);
});

const f = (...names) => names.map((filename) => ({ filename }));
const both = (names) => [jobsToRun(f(...names)).e2e, selectE2e(f(...names), { root: ROOT })];

test('e2e on a PR: server code of a full category runs every spec', () => {
  for (const n of [
    'apps/api/src/modules/ledger/index.ts', 'apps/api/src/modules/import-sessions/index.ts', 'apps/api/src/modules/identity/index.ts',
    'apps/api/src/modules/household/index.ts', 'apps/api/src/modules/vault-items/index.ts', 'apps/api/src/modules/data-erasure/index.ts',
    'apps/api/src/platform/db/client.ts', 'apps/api/src/modules/bulk-actions/index.ts', 'packages/domain-kernel/src/money.ts',
  ]) {
    const [job, sel] = both([n]);
    assert.equal(job, true, n);
    assert.equal(sel.all, true, n);
  }
});

test('e2e on a PR: money entry, sign-in and import screens run the affected specs', () => {
  for (const n of ['apps/web/src/import/FilesStep.tsx', 'apps/web/src/pages/ImportWizardPage.tsx', 'apps/web/src/auth/SignInPage.tsx', 'apps/web/src/transactions/NewTransactionDialog.tsx', 'apps/web/src/accounts/AccountsPage.tsx']) {
    const [job, sel] = both([n]);
    assert.equal(job, true, n);
    assert.equal(sel.run, true, n);
  }
});

test('e2e on a PR: other screens, ui, i18n, api-contract and light server code wait for main', () => {
  for (const n of [
    'apps/web/src/planning/BudgetPage.tsx', 'apps/web/src/categories/CategoriesPage.tsx', 'apps/web/src/App.tsx', 'packages/ui/src/index.ts',
    'packages/i18n/src/index.ts', 'packages/api-contract/src/schema.ts', 'apps/api/src/modules/categories/index.ts',
    'apps/api/src/modules/ledger/x.test.ts', 'apps/web/src/import/x.test.tsx', 'apps/web/src/import/README.md',
  ]) {
    const [job, sel] = both([n]);
    assert.equal(job, false, n);
    assert.equal(sel.run, false, n);
  }
});

test('e2e on a PR: an unknown package and the web root config still run every spec', () => {
  assert.equal(selectE2e(f('packages/new-thing/src/a.ts'), { root: ROOT }).all, true);
  assert.equal(selectE2e(f('apps/web/vite.config.ts'), { root: ROOT }).all, true);
});
