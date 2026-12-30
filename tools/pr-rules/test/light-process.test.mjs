// Створено: 2026-12-23 · Оновлено: 2026-12-23
// Light process until the first server launch (owner, 2026-12-23, docs/decisions/log/2026-12-23-owner-light-process.md):
// the import category, a light PR merges without a review verdict, and which changes run the e2e specs on a PR.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { jobsToRun } from '../lib/ci-paths.mjs';
import { evaluate as dailyEvaluate } from '../lib/daily.mjs';
import { selectE2e } from '../lib/e2e-select.mjs';
import { isLightPr } from '../lib/light.mjs';
import { evaluateGate } from '../lib/merge-gate.mjs';
import { MODEL_CHECKED_CATEGORIES, evaluate, syncConfirm } from '../lib/merge-ready.mjs';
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

function world({ reviews = [review(1, OLD, 'Verdict: Ready')], files = ['apps/web/src/pages/a.ts'], labels = [], body = '', changed = files.length, pages = [reviews], owner = 'owner', checks = 'success' } = {}) {
  const pr = { head: { sha: HEAD }, labels: labels.map((name) => ({ name })), body, draft: false, changed_files: changed, created_at: '2026-12-23T00:00:00Z', base: { repo: { owner: owner ? { login: owner } : null } }, mergeable_state: 'clean' };
  return async (args) => {
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify(pr);
    if (p.includes('/reviews')) {
      if (pages === null) throw new Error('HTTP 500');
      return JSON.stringify(pages);
    }
    if (p.includes('/pulls/') && p.includes('/files')) return JSON.stringify([files.map((filename) => ({ filename, additions: 1, deletions: 0 }))]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: ['web', 'requirements'].map((name, id) => ({ id, name, status: 'completed', conclusion: checks })) }]);
    if (p.includes('/compare/')) return JSON.stringify({ files: [] });
    if (p.includes('/comments')) return JSON.stringify([[]]);
    throw new Error(`unexpected ${p}`);
  };
}
const gate = async (o) => (await evaluateGate(7, { gh: world(o) })).state;
const ready = async (o) => (await evaluate(7, { gh: world(o), sleep: async () => {} })).ready;

const CR = 'Verdict: Changes requested';
const NO_REVIEW = /light PR: no review needed/;

for (const [name, o] of [
  ['no review at all', { reviews: [] }],
  ['only a comment without a verdict line', { reviews: [review(1, OLD, 'Looks fine')] }],
  ['a review from another account', { reviews: [{ ...review(1, HEAD, CR), user: { login: 'someone' } }] }],
  ['Ready on the head', { reviews: [review(1, HEAD, 'Verdict: Ready')] }],
  ['Ready on an earlier commit', {}],
  ['Ready on a commit that is no longer in the PR', { reviews: [review(1, FOREIGN, 'Verdict: Ready')] }],
  ['«Changes requested», then a newer Ready on any commit', { reviews: [review(1, HEAD, CR), review(2, OLD, 'Verdict: Ready')] }],
  ['«Security verdict: Changes requested», then a newer security Ready', { reviews: [review(1, HEAD, 'Security verdict: Changes requested'), review(2, OLD, 'Security verdict: Ready')] }],
  ['a requirement outside the reviewed list', { files: ['docs/requirements/bud/BUD-03.md'], labels: ['owner-decision'], body: 'Рішення власника (2026-12-23): «так»' }],
]) {
  test(`light PR accepted by merge-gate, merge-ready and the daily check: ${name}`, async () => {
    assert.equal(await gate(o), 'ready');
    assert.equal(await ready(o), true);
    assert.equal(daily({ reviews: o.reviews, files: o.files, labels: o.labels, body: o.body }), '');
  });
}

test('light PR without a verdict says so', async () => {
  const r = await evaluateGate(7, { gh: world({ reviews: [] }) });
  assert.ok(r.lines.some((l) => l.ok && NO_REVIEW.test(l.text)));
});

for (const [name, reviews] of [
  ['on the head', [review(1, HEAD, CR)]],
  ['on an earlier commit', [review(1, OLD, CR)]],
  ['after a Ready', [review(1, OLD, 'Verdict: Ready'), review(2, OLD, CR)]],
]) {
  test(`light PR with a latest «Changes requested» ${name} stays blocked`, async () => {
    assert.equal(await gate({ reviews }), 'notready');
    assert.equal(await ready({ reviews }), false);
    assert.match(daily({ reviews }), /останній вердикт був «Changes requested»/);
    const r = await syncConfirm(7, { gh: world({ reviews }), git: () => assert.fail('no git call'), fetch: false });
    assert.equal(r.posted, 0);
    assert.match(r.lines[0], /Changes requested/);
  });
}

for (const [name, reviews] of [
  ['with no other review', [review(1, HEAD, 'Security verdict: Changes requested')]],
  ['after a security Ready', [review(1, OLD, 'Security verdict: Ready'), review(2, OLD, 'Security verdict: Changes requested')]],
  ['beside a Ready', [review(1, HEAD, 'Verdict: Ready'), review(2, HEAD, 'Security verdict: Changes requested')]],
]) {
  test(`light PR with a latest «Security verdict: Changes requested» ${name} stays blocked`, async () => {
    assert.equal(await gate({ reviews }), 'notready');
    assert.equal(await ready({ reviews }), false);
    assert.match(daily({ reviews }), /останній вердикт був «Changes requested»/);
    const r = await syncConfirm(7, { gh: world({ reviews }), git: () => assert.fail('no git call'), fetch: false });
    assert.equal(r.posted, 0);
    assert.match(r.lines[0], /Security verdict.*Changes requested/);
  });
}

for (const [name, o] of [
  ['a sensitive label', { labels: ['sensitive'] }],
  ['a sensitive category label', { labels: ['sensitive:money'] }],
  ['sensitive files without the label', { files: ['apps/api/src/modules/import-sessions/index.ts'] }],
  ['the owner-decision label', { labels: ['owner-decision'], body: 'Рішення власника (2026-12-23): «так»' }],
  ['rule files without the label', { files: ['AGENTS.md'], body: 'Рішення власника (2026-12-23): «так»' }],
  ['a reviewed requirement without the label', { files: ['docs/requirements/acc/ACC-10.md'], body: 'Рішення власника (2026-12-23): «так»' }],
  ['a truncated files list', { changed: 2 }],
  ['no changed_files count', { changed: null }],
  ...[
    'apps/api/src/end-sessions.ts', 'apps/api/src/platform/adapters/password-breach/http.ts', 'apps/api/src/platform/adapters/captcha/http.ts',
    'apps/api/src/platform/adapters/access-keys.ts', 'apps/api/src/platform/modules/rules.ts', 'apps/api/src/modules/audit/index.ts',
    'apps/api/src/platform/telemetry/redaction.ts', 'apps/api/src/platform/adapters/object-storage/s3.ts', 'apps/api/src/platform/adapters/erasure-log/live.ts',
    'apps/api/import-library/templates/monobank.card.csv.json', 'tools/lead/mg.sh', 'tools/housekeeping/index.mjs', 'tools/pr-cycle/review-brief.mjs', 'tools/release-build/index.mjs',
    'tools/ci-gates/coverage.mjs', 'docs/adr/0008-branch-pr-rules.md', 'docs/ops/agent-access.md',
  ].map((n) => [`a protection or merge tool: ${n}`, { files: [n] }]),
  ['no known repo owner', { owner: null }],
]) {
  test(`full rule still applies: ${name}`, async () => {
    for (const reviews of [[], [review(1, OLD, 'Verdict: Ready'), review(2, HEAD, 'Security verdict: Ready')]]) {
      assert.equal(await gate({ ...o, reviews }), 'notready');
      assert.equal(await ready({ ...o, reviews }), false);
    }
  });
}

for (const [name, body, state = 'COMMENTED'] of [
  ['an unknown value', 'Verdict: Blocked'],
  ['a conditional Ready', 'Verdict: Ready once B1 is fixed'],
  ['an unknown security value', 'Security verdict: Changes are requested'],
  ['GitHub «Request changes» without a verdict line', 'fix it', 'CHANGES_REQUESTED'],
]) {
  test(`light PR: a verdict that cannot be read is not «no review»: ${name}`, async () => {
    const reviews = [{ ...review(1, HEAD, body), state }];
    assert.equal(await gate({ reviews }), 'notready');
    assert.equal(await ready({ reviews }), false);
    assert.match(daily({ reviews }), /злито без рецензії/);
    const fixed = [...reviews, review(2, HEAD, 'Verdict: Ready')];
    assert.equal(await gate({ reviews: fixed }), 'ready');
    assert.equal(daily({ reviews: fixed }), '');
  });
}

for (const [name, pages] of [
  ['the request fails', null],
  ['the answer is not a list of pages', { message: 'Server Error' }],
  ['a page is not a list', [{ message: 'Server Error' }]],
  ['there is no page', []],
]) {
  test(`unreadable reviews never count as «no verdict»: ${name}`, async () => {
    await assert.rejects(gate({ pages }));
    await assert.rejects(ready({ pages }));
    await assert.rejects(syncConfirm(7, { gh: world({ pages }), fetch: false }));
  });
}

test('light PR: CI and the owner «stop» still count', async () => {
  assert.equal(await ready({ reviews: [], checks: 'failure' }), false);
  assert.match(daily({ reviews: [], comments: [{ id: 1, user: 'owner', created_at: '2026-12-23T12:00:00Z', body: 'stop' }] }), /stop/);
});

test('isLightPr: a screen is light; a truncated file list or a sensitive base map is not', () => {
  const files = [{ filename: 'apps/web/src/App.tsx' }];
  assert.equal(isLightPr({ files }), true);
  assert.equal(isLightPr({ files, truncated: true }), false);
  assert.equal(isLightPr({ files, baseMap: { sensitive: true, categories: ['money'], files: {} } }), false);
});

for (const [name, reviews] of [['no review', []], ['Ready on an earlier commit', [review(1, OLD, 'Verdict: Ready')]]]) {
  test(`light PR, --sync-confirm with ${name}: nothing posted, no refusal`, async () => {
    const r = await syncConfirm(7, { gh: world({ reviews }), git: () => assert.fail('no git call'), fetch: false });
    assert.equal(r.posted, 0);
    assert.match(r.lines[0], NO_REVIEW);
  });
}

const daily = (over) => {
  const files = over.files ?? ['apps/web/src/pages/a.ts'];
  const run = (name, conclusion, id) => ({ id, name, status: 'completed', conclusion, completed_at: '2026-12-23T10:00:00Z', started_at: '2026-12-23T09:00:00Z' });
  const pr = {
    number: 7, merged_at: '2026-12-23T23:00:00Z', head_sha: HEAD, labels: over.labels ?? [], body: over.body ?? '',
    files: files.map((filename) => ({ filename, patch: '+x' })),
    reviews: over.reviews?.map((r) => ({ ...r, user: r.user.login })) ?? [{ id: 1, user: 'owner', state: 'COMMENTED', commit_id: OLD, submitted_at: '2026-12-23T11:00:00Z', body: 'Verdict: Ready' }, ...(over.security ? [{ id: 2, user: 'owner', state: 'COMMENTED', commit_id: HEAD, submitted_at: '2026-12-23T11:00:00Z', body: 'Security verdict: Ready' }] : [])],
    comments: over.comments ?? [],
    ...(over.truncated ? { filesTruncated: true } : {}),
    ...(over.unread ? { reviews: undefined } : {}),
    requiredJobs: ['e2e'], checkRuns: [run('e2e', over.e2e ?? 'success', 1)],
  };
  return dailyEvaluate({ now: '2026-12-24T00:00:00Z', owner: 'owner', window: {}, pulls: [pr] }).findings.map((f) => f.message).join('\n');
};

test('daily check: a full PR still needs Ready on the merged head; unread reviews are no «no verdict»', () => {
  assert.equal(daily({}), '');
  assert.match(daily({ reviews: [], labels: ['sensitive'] }), /злито без рецензії/);
  assert.match(daily({ reviews: [], labels: ['owner-decision'] }), /злито без рецензії/);
  assert.match(daily({ reviews: [], truncated: true }), /злито без рецензії/);
  assert.match(daily({ labels: ['sensitive'], security: true }), /коміти після рецензії/);
  assert.match(daily({ files: ['apps/api/src/modules/ledger/x.ts'], security: true }), /коміти після рецензії/);
  assert.match(daily({ unread: true }), /злито без рецензії|коміти після рецензії/);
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

// owner 2026-12-30: UI source runs the accessibility spec alone; the screen specs still wait for main.
test('e2e on a PR: other screens and ui run only the accessibility spec', () => {
  for (const n of ['apps/web/src/planning/BudgetPage.tsx', 'apps/web/src/categories/CategoriesPage.tsx', 'apps/web/src/App.tsx', 'packages/ui/src/index.ts']) {
    const [job, sel] = both([n]);
    assert.equal(job, true, n);
    assert.deepEqual(sel, { run: true, all: false, specs: ['ds06-a11y-v2.spec.ts'] }, n);
  }
});

test('e2e on a PR: i18n, api-contract and light server code wait for main', () => {
  for (const n of [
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
