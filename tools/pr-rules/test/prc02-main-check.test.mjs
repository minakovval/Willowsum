// PRC-02 (weekly review 57, items 3-5): `Verdict: Ready (<sha>)`, the alert issue that closes itself, a cancelled
// duplicate run, and one `main-check` issue per check. No network: `fetch` is stubbed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { afterEach, test } from 'node:test';
import { evaluate, verdictOf } from '../lib/daily.mjs';
import { closeAlertIssue, mayCloseAlert, upsertAlertIssue } from '../lib/fetch.mjs';
import { client } from '../lib/github.mjs';
import { latestVerdict } from '../lib/merge-ready.mjs';

const SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

// Item 3: verdictOf.
test('PRC-02 item 3: the plain form and the form with the head SHA both give Ready, review and security', () => {
  assert.equal(verdictOf('Verdict: Ready', 'review'), 'Ready');
  assert.equal(verdictOf(`Verdict: Ready (${SHA})`, 'review'), 'Ready');
  assert.equal(verdictOf(`**Verdict: Ready** (${SHA.slice(0, 7)})`, 'review'), 'Ready');
  assert.equal(verdictOf('Security verdict: Ready', 'security'), 'Ready');
  assert.equal(verdictOf(`Security verdict: Ready (${SHA})`, 'security'), 'Ready');
  assert.equal(verdictOf(`Verdict: Ready (${SHA})`, 'security'), null);
});

test('PRC-02 item 3: a footer after the verdict does not hide it, and a SHA does not make a conditional Ready', () => {
  assert.equal(verdictOf(`## Review\nVerdict: Ready (${SHA})\n\n---\nModel: opus\nPosted by the reviewer`, 'review'), 'Ready');
  assert.equal(verdictOf(`Verdict: Ready (${SHA}) once B1 is fixed`, 'review'), null);
  assert.equal(verdictOf('Verdict: Ready (not a sha)', 'review'), null);
});

test('PRC-02 item 3: «Changes requested» and «Not ready» with a SHA stay negative and the last line wins', () => {
  assert.equal(verdictOf(`Verdict: Changes requested (${SHA})`, 'review'), 'Changes requested');
  assert.equal(verdictOf(`Security verdict: Not ready (${SHA})`, 'security'), 'Not ready');
  assert.equal(verdictOf(`Verdict: Ready (${SHA})\nVerdict: Changes requested`, 'review'), 'Changes requested');
});

test('PRC-02 item 3: merge-ready still compares the review commit, not the text: a Ready (sha) on an older commit is on that commit', () => {
  const reviews = [{ id: 1, commit_id: 'b'.repeat(40), body: `Verdict: Ready (${SHA})`, submitted_at: '2026-12-10T10:00:00Z', state: 'COMMENTED' }];
  assert.deepEqual(latestVerdict(reviews, 'review'), { verdict: 'Ready', commit: 'b'.repeat(40), id: 1, at: Date.parse('2026-12-10T10:00:00Z') });
});

// Items 4 and 5: the alert issue helper.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
function serve(routes) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method ?? 'GET'} ${u.pathname}${u.search}`;
    calls.push({ key, body: init.body ? JSON.parse(init.body) : undefined });
    const r = routes[key];
    if (!r) return new Response('{"message":"Not Found"}', { status: 404 });
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  };
  return calls;
}
const gh = () => client({ token: 'test-token-not-real', repo: 'o/r' });
const LIST = 'GET /repos/o/r/issues?labels=main-check&state=open&per_page=100';
const bot = { login: 'github-actions[bot]' };
const issue = (number, check, over = {}) => ({ number, user: bot, title: 'x', body: `<!-- main-check:${check} -->\nreport`, html_url: `u${number}`, ...over });
const WIN = { until: '2026-12-10T05:41:00Z' };

test('PRC-02 daily issue close: a green run closes the daily issue it opened, with a comment, and nothing else', async () => {
  const calls = serve({
    [LIST]: { body: [issue(3, 'secret-scan'), issue(4, 'daily-main-check'), issue(5, 'daily-main-check', { user: { login: 'someone' } })] },
    'POST /repos/o/r/issues/4/comments': { status: 201 },
    'PATCH /repos/o/r/issues/4': { body: {} },
  });
  assert.equal(await closeAlertIssue(gh(), { check: 'daily-main-check', note: 'green' }), 4);
  assert.deepEqual(calls.map((c) => c.key), [LIST, 'POST /repos/o/r/issues/4/comments', 'PATCH /repos/o/r/issues/4']);
  assert.equal(calls[2].body.state, 'closed');
});

test('PRC-02 daily issue close: nothing is closed when no open issue is ours: another author, a PR, another check, a title alone', async () => {
  const calls = serve({
    [LIST]: {
      body: [
        issue(1, 'daily-main-check', { user: { login: 'someone' } }),
        issue(2, 'daily-main-check', { pull_request: {} }),
        issue(3, 'e2e-main'),
        { number: 6, user: bot, title: 'Щоденна перевірка main (CICD-01): x', body: '<!-- main-check:e2e-main -->', html_url: 'u6' },
        { number: 7, user: { login: 'someone' }, title: 'Щоденна перевірка main (CICD-01): x', body: 'plain', html_url: 'u7' },
      ],
    },
  });
  assert.equal(await closeAlertIssue(gh(), { check: 'daily-main-check', note: 'green' }), null);
  assert.deepEqual(calls.map((c) => c.key), [LIST]);
});

test('PRC-02 daily issue close: the issue the daily check opened before markers existed (bot, label, its title, no marker) is closed too', async () => {
  const calls = serve({
    [LIST]: { body: [{ number: 9, user: bot, title: 'Щоденна перевірка main (CICD-01): знайдено порушення, 2026-12-09', body: 'old', html_url: 'u9' }] },
    'POST /repos/o/r/issues/9/comments': { status: 201 },
    'PATCH /repos/o/r/issues/9': {},
  });
  assert.equal(await closeAlertIssue(gh(), { check: 'daily-main-check', note: 'green' }), 9);
  assert.equal(calls.length, 3);
});

test('PRC-02 daily issue close: an API error while closing is thrown, not swallowed', async () => {
  serve({ [LIST]: { status: 502, body: {} } });
  await assert.rejects(closeAlertIssue(gh(), { check: 'daily-main-check', note: 'green' }), /HTTP 502/);
  serve({ [LIST]: { body: [issue(4, 'daily-main-check')] }, 'POST /repos/o/r/issues/4/comments': { status: 500, body: {} } });
  await assert.rejects(closeAlertIssue(gh(), { check: 'daily-main-check', note: 'green' }), /HTTP 500/);
});

test('PRC-02 item 5: one issue per check: a red run of one check comments on its own issue, never on another check`s', async () => {
  const calls = serve({
    'POST /repos/o/r/labels': { status: 422 },
    [LIST]: { body: [issue(3, 'secret-scan'), issue(4, 'daily-main-check')] },
    'POST /repos/o/r/issues/3/comments': { status: 201 },
  });
  assert.equal(await upsertAlertIssue(gh(), 'red', WIN, { check: 'secret-scan' }), 'u3');
  assert.ok(!calls.some((c) => c.key.includes('/issues/4')));
});

test('PRC-02 item 5: no open issue of this check opens one with the label, the marker and the check in the title', async () => {
  const calls = serve({
    'POST /repos/o/r/labels': { status: 422 },
    [LIST]: { body: [issue(4, 'daily-main-check'), issue(8, 'secret-scan', { user: { login: 'someone' } })] },
    'POST /repos/o/r/issues': { status: 201, body: { html_url: 'new' } },
  });
  assert.equal(await upsertAlertIssue(gh(), 'red', WIN, { check: 'secret-scan', title: 'secret-scan on main is red' }), 'new');
  const made = calls.at(-1).body;
  assert.deepEqual(made.labels, ['main-check']);
  assert.equal(made.title, 'secret-scan on main is red');
  assert.match(made.body, /^<!-- main-check:secret-scan -->/);
});

test('PRC-02 item 5: an API error while reading the open issues is thrown, so the red run is not lost silently', async () => {
  serve({ 'POST /repos/o/r/labels': { status: 422 }, [LIST]: { status: 500, body: {} } });
  await assert.rejects(upsertAlertIssue(gh(), 'red', WIN, { check: 'secret-scan' }), /HTTP 500/);
});

// Item 4: a cancelled duplicate run.
const JOBS = ['traceability', 'web'];
const HEAD = 'a'.repeat(40);
const MERGE = 'c'.repeat(40);
const run = (id, name, conclusion, started) => ({ id, name, app: 'github-actions', status: 'completed', conclusion, started_at: started, completed_at: '2026-12-10T09:50:00Z' });
const findings = (checkRuns) =>
  evaluate({
    now: '2026-12-10T12:00:00Z',
    window: { since: '2026-12-09T11:00:00Z', until: '2026-12-10T12:00:00Z' },
    owner: 'repo-owner',
    main: { name: 'main', head: MERGE },
    activities: [{ timestamp: '2026-12-10T10:00:00Z', activity_type: 'pr_merge', before: 'b'.repeat(40), after: MERGE, actor: 'repo-owner' }],
    commits: [{ sha: MERGE, date: '2026-12-10T10:00:00Z', title: 'PRC-02: x (#9)', pulls: [{ number: 9, merged_at: '2026-12-10T10:00:00Z', merge_commit_sha: MERGE, base_ref: 'main' }] }],
    pulls: [
      {
        number: 9, title: 'PRC-02: x', merged_at: '2026-12-10T10:00:00Z', base_ref: 'main', head_sha: HEAD, head_date: '2026-12-10T09:40:00Z', merge_commit_sha: MERGE, labels: [],
        files: [{ filename: 'docs/ops/integrations.md', status: 'modified' }],
        reviews: [{ id: 1, body: 'Verdict: Ready', commit_id: HEAD, submitted_at: '2026-12-10T09:55:00Z', user: 'repo-owner', state: 'COMMENTED' }],
        comments: [], checkRuns, requiredJobs: JOBS,
      },
    ],
    branches: [],
  }).findings.filter((f) => f.rule === 'FR 3').map((f) => f.message).join('\n');

test('PRC-02 daily issue close: a cancelled run with a later successful run of the same job on the same head is no violation', () => {
  assert.equal(findings([run(20, 'traceability', 'cancelled', '2026-12-10T09:46:00Z'), run(10, 'traceability', 'success', '2026-12-10T09:47:00Z'), run(11, 'web', 'success', '2026-12-10T09:47:00Z')]), '');
});

test('PRC-02 daily issue close: a cancelled run stays a violation without a later success: none, an older one, another job, or no start time', () => {
  const web = run(11, 'web', 'success', '2026-12-10T09:47:00Z');
  const cancelled = run(20, 'traceability', 'cancelled', '2026-12-10T09:46:00Z');
  const bad = (rs) => assert.match(findings(rs), /traceability: cancelled/);
  bad([cancelled, web]);
  bad([cancelled, run(10, 'traceability', 'success', '2026-12-10T09:40:00Z'), web]);
  bad([cancelled, run(10, 'traceability', 'failure', '2026-12-10T09:47:00Z'), web]);
  bad([cancelled, run(10, 'web', 'success', '2026-12-10T09:47:00Z'), web]);
  bad([{ ...cancelled, started_at: undefined }, run(10, 'traceability', 'success', '2026-12-10T09:47:00Z'), web]);
});

// Item 5: the workflows.
const read = (p) => fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
test('PRC-02 item 5: secret-scan alerts through the helper; only the alert job writes issues, the scan job reads contents only', () => {
  const w = read('.github/workflows/secret-scan.yml');
  assert.match(w, /^permissions:\n {2}contents: read$/m);
  const alert = w.slice(w.indexOf('\n  alert:'));
  assert.match(alert, /issues: write/);
  assert.match(alert, /if: failure\(\) && github\.ref == 'refs\/heads\/main'/);
  assert.match(alert, /main-check alert --check secret-scan/);
  assert.equal(w.slice(0, w.indexOf('\n  alert:')).includes('issues:'), false);
  assert.equal((w.match(/issues: write/g) ?? []).length, 1);
});

test('PRC-02 daily issue close: the daily check closes its issue on a green run, and keeps issues: write', () => {
  const w = read('.github/workflows/daily-main-check.yml');
  assert.match(w, /issues: write/);
  const idx = read('tools/pr-rules/index.mjs');
  assert.match(idx, /closeAlertIssue\(client\(\)/);
  assert.match(idx, /mayCloseAlert\(/);
});

test('PRC-02 daily issue close: a green run closes only after a full chained window: a manual since/until/input, a partial or gapped window, or no window do not close', () => {
  const full = { until: '2026-12-10T05:41:00Z' };
  assert.equal(mayCloseAlert({ window: full, manualWindow: false }), true);
  assert.equal(mayCloseAlert({ window: full, manualWindow: true }), false);
  assert.equal(mayCloseAlert({ window: { ...full, partial: true }, manualWindow: false }), false);
  assert.equal(mayCloseAlert({ window: { ...full, gap: 'x' }, manualWindow: false }), false);
  assert.equal(mayCloseAlert({ window: undefined, manualWindow: false }), false);
});
