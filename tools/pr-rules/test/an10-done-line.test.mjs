// АН-10 (A10, docs/plans/release-dev-analytics.md; Q-083, Б8): the warning issue of the daily completeness check is not
// closed by a green run; it closes only by a «Що зроблено:» comment. No network (`fetch` is stubbed) and no clock (`now` is passed).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { afterEach, test } from 'node:test';
import { closeAlertOnDone, overdueNote, upsertAlertIssue } from '../lib/fetch.mjs';
import { client } from '../lib/github.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const { reaction } = JSON.parse(fs.readFileSync(`${ROOT}tools/progress-dashboard/thresholds.json`, 'utf8'));
const OPTS = { check: 'completeness', prefix: reaction.doneLinePrefix, allowed: reaction.doneBy };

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
const COMMENTS = 'GET /repos/o/r/issues/7/comments?per_page=100';
const bot = { login: 'github-actions[bot]' };
const ISSUE = { number: 7, user: bot, title: 'x', body: '<!-- main-check:completeness -->\nreport', html_url: 'u7', created_at: '2026-12-18T06:20:00Z' };
const report = (at) => ({ user: bot, author_association: 'NONE', created_at: at, body: 'Щоденна перевірка повноти: порушень 1' });
const line = (at, body, who = 'lead-account', assoc = 'OWNER') => ({ user: { login: who }, author_association: assoc, created_at: at, body });
const CLOSE = { 'POST /repos/o/r/issues/7/comments': { status: 201 }, 'PATCH /repos/o/r/issues/7': {} };
const setup = (comments) => serve({ [LIST]: { body: [ISSUE] }, [COMMENTS]: { body: comments }, ...CLOSE });
const closed = (calls) => calls.some((c) => c.key === 'PATCH /repos/o/r/issues/7' && c.body.state === 'closed');

test('АН-10: a green run does not close the issue (no line: nothing is posted or closed)', async () => {
  const calls = setup([report('2026-12-18T06:20:00Z')]);
  assert.equal(await closeAlertOnDone(gh(), OPTS), null);
  assert.ok(!calls.some((c) => c.key.startsWith('PATCH') || c.key.startsWith('POST')));
  // and the completeness workflow has no step that closes by a green run
  const wf = fs.readFileSync(`${ROOT}.github/workflows/daily-completeness.yml`, 'utf8');
  assert.doesNotMatch(wf, /closeAlertIssue|main-check close/);
});

test('АН-10: a «Що зроблено:» line of the owner after the last report closes the issue, and the closing is recorded in a comment', async () => {
  const calls = setup([report('2026-12-18T06:20:00Z'), line('2026-12-18T15:00:00Z', 'Що зроблено: виправив запис PR #2001, перевірив журнал')]);
  assert.equal(await closeAlertOnDone(gh(), OPTS), 7);
  assert.ok(closed(calls));
  assert.match(calls.find((c) => c.key === 'POST /repos/o/r/issues/7/comments').body.body, /Закрито за рядком/);
});

test('АН-10: a line that is not the form does not close: another start, an empty line, another author, an older line than the last report', async () => {
  const cases = {
    'another start': [report('2026-12-18T06:20:00Z'), line('2026-12-18T15:00:00Z', 'Зроблено все')],
    'the prefix alone': [report('2026-12-18T06:20:00Z'), line('2026-12-18T15:00:00Z', 'Що зроблено:   ')],
    'a stranger (no write role)': [report('2026-12-18T06:20:00Z'), line('2026-12-18T15:00:00Z', 'Що зроблено: нічого', 'stranger', 'NONE')],
    'the bot itself': [report('2026-12-18T06:20:00Z'), { ...report('2026-12-18T07:00:00Z'), body: 'Що зроблено: сам' }],
    'older than the last report': [line('2026-12-18T10:00:00Z', 'Що зроблено: учора'), report('2026-12-19T06:20:00Z')],
  };
  for (const [name, comments] of Object.entries(cases)) {
    const calls = setup(comments);
    assert.equal(await closeAlertOnDone(gh(), OPTS), null, name);
    assert.ok(!closed(calls), name);
  }
});

test('АН-10: the line is matched without regard to case and leading blanks', async () => {
  const calls = setup([report('2026-12-18T06:20:00Z'), line('2026-12-18T15:00:00Z', '\n  що зроблено: готово')]);
  assert.equal(await closeAlertOnDone(gh(), OPTS), 7);
  assert.ok(closed(calls));
});

test('АН-10: another check`s issue is never closed by the line, and with no open issue nothing happens', async () => {
  const other = { ...ISSUE, body: '<!-- main-check:secret-scan -->' };
  const calls = serve({ [LIST]: { body: [other] } });
  assert.equal(await closeAlertOnDone(gh(), OPTS), null);
  assert.deepEqual(calls.map((c) => c.key), [LIST]);
});

test('АН-10: an API error while reading the comments or closing is thrown, not swallowed', async () => {
  serve({ [LIST]: { body: [ISSUE] }, [COMMENTS]: { status: 502, body: {} } });
  await assert.rejects(closeAlertOnDone(gh(), OPTS), /HTTP 502/);
  serve({ [LIST]: { body: [ISSUE] }, [COMMENTS]: { body: [report('2026-12-18T06:20:00Z'), line('2026-12-18T15:00:00Z', 'Що зроблено: ок')] }, 'POST /repos/o/r/issues/7/comments': { status: 500, body: {} } });
  await assert.rejects(closeAlertOnDone(gh(), OPTS), /HTTP 500/);
});

test('АН-10 (Б8): an issue open longer than the reaction term says so in the next report; within the term it does not', async () => {
  const R = { hours: reaction.reactionHours, prefix: reaction.doneLinePrefix };
  const created = Date.parse(ISSUE.created_at);
  assert.equal(overdueNote(ISSUE, { ...R, now: created + (reaction.reactionHours - 1) * 36e5 }), '');
  assert.match(overdueNote(ISSUE, { ...R, now: created + (reaction.reactionHours + 2) * 36e5 }), /Прострочено: issue відкрите 26 год/);
  assert.equal(overdueNote({ ...ISSUE, created_at: 'not a date' }, { ...R, now: created }), '');
  const calls = serve({ 'POST /repos/o/r/labels': { status: 422 }, [LIST]: { body: [ISSUE] }, 'POST /repos/o/r/issues/7/comments': { status: 201 } });
  await upsertAlertIssue(gh(), 'red', { until: '2026-12-19T06:20:00Z' }, { check: 'completeness', doneLine: R.prefix, reaction: { ...R, now: created + 30 * 36e5 } });
  assert.match(calls.at(-1).body.body, /^red\n?Прострочено/);
});

test('АН-10: the new issue tells that only the line closes it', async () => {
  const calls = serve({ 'POST /repos/o/r/labels': { status: 422 }, [LIST]: { body: [] }, 'POST /repos/o/r/issues': { status: 201, body: { html_url: 'n' } } });
  await upsertAlertIssue(gh(), 'red', { until: '2026-12-19T06:20:00Z' }, { check: 'completeness', doneLine: reaction.doneLinePrefix });
  assert.match(calls.at(-1).body.body, /лише коментар, що починається з «Що зроблено:»/);
});

test('АН-10: the workflow closes before it alerts, keeps minimal permissions and pins actions, and no run: script interpolates an expression', () => {
  const wf = fs.readFileSync(`${ROOT}.github/workflows/daily-completeness.yml`, 'utf8');
  assert.ok(wf.indexOf('main-check done --check completeness') > 0 && wf.indexOf('main-check done') < wf.indexOf('main-check alert'));
  assert.match(wf, /^permissions: \{\}$/m);
  assert.match(wf, /contents: read[^\n]*\n\s+issues: write/);
  assert.doesNotMatch(wf, /(pull-requests|actions|checks|statuses|packages|id-token): write/);
  for (const m of wf.matchAll(/uses: (\S+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, m[1]);
  const runs = [...wf.matchAll(/^\s+run: (.*)$/gm)].map((m) => m[1]);
  assert.ok(runs.length >= 4);
  for (const r of runs) assert.doesNotMatch(r, /\$\{\{/, r);
  assert.doesNotMatch(wf, /secrets\./);
});
