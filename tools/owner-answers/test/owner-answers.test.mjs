import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRegister, parseIssue, classify, render, proposedEdit, ownerIssues, chatMark, applyEdits, prBody, MARKER } from '../lib.mjs';
import { spawnSync } from 'node:child_process';
import { readDirection, planProblems, directionProblems } from '../../pr-rules/lib/direction-line.mjs';
import { fileURLToPath } from 'node:url';

const MARK = fileURLToPath(new URL('../mark.mjs', import.meta.url));

const NOW = new Date('2026-12-10T16:00:00Z').getTime();
const reg = parseRegister([
  '| Q-034 | Р | family | #225 | Питання? | а) x; б) y | до релізу | відповідь: б (2026-12-06, #1298) |',
  '| Q-035 | Р | family | #225 | Питання? | а) так | до релізу | відкрите |',
  '| Q-042 | Р | cloud | x | Питання? | а) a | до релізу | відкрите |',
  '| Q-043 | Р | cloud | x | Питання? | а) a | до релізу | відкрите |',
].join('\n'));
const q = (n, key, letter, text, created, comment = '—') => ({
  number: n, created_at: created, user: { login: 'minakovval' }, performed_via_github_app: null, title: `Відповідь ${key}`,
  body: `<!-- owner-key: q:${key} -->\n<!-- owner-answer ${key} ${letter} -->\n**Питання ${key}**\n\n**Відповідь:** ${letter}) ${text}\n\n**Коментар:** ${comment}\n\n_Надіслано з дашборда._`,
});
const dec = (n, created) => ({ number: n, created_at: created, title: 'Рішення', body: '<!-- owner-key: decall:2026-12-06 -->\n<!-- owner-decision all 2026-12-01 2026-12-06 ok -->\nтекст' });

test('register status is the last cell', () => {
  assert.equal(reg['Q-035'].status, 'відкрите');
  assert.match(reg['Q-034'].status, /^відповідь/u);
});

test('parseIssue reads key, letter, text and an empty comment', () => {
  const p = parseIssue(q(1, 'Q-042', 'а', 'Так — як рекомендовано', '2026-12-10T10:00:00Z'));
  assert.deepEqual([p.kind, p.key, p.letter, p.text, p.comment], ['q', 'Q-042', 'а', 'Так — як рекомендовано', '']);
});

test('simple pick gives the register format; repeated answers take the latest', () => {
  const c = classify([q(1305, 'Q-042', 'а', 'старе', '2026-12-07T10:00:00Z'), q(1381, 'Q-042', 'б', 'нове', '2026-12-10T10:00:00Z')], reg, '', NOW);
  assert.equal(c.propose.length, 1);
  assert.equal(proposedEdit(c.propose[0]), 'Q-042: відкрите → відповідь (2026-12-10, «б»): нове (#1381)');
  assert.deepEqual(c.superseded.map((s) => [s.n, s.by]), [[1305, 1381]]);
  assert.equal(c.propose[0].hours, 78); // the oldest answer of the question counts
});

test('a comment, a missing row or an answered row are not proposed', () => {
  const c = classify([
    q(1, 'Q-035', 'а', 'так', '2026-12-09T10:00:00Z', 'а чому?'),
    q(2, 'Q-999', 'а', 'так', '2026-12-09T10:00:00Z'),
    q(3, 'Q-034', 'б', 'так', '2026-12-09T10:00:00Z'),
  ], reg, '', NOW);
  assert.equal(c.propose.length, 0);
  assert.deepEqual(c.manual.map((m) => m.why), ['has an owner comment', 'no register row']);
  assert.equal(c.done.length, 1);
});

test('decall answers are done only when the decision log names the issue', () => {
  assert.equal(classify([dec(1307, '2026-12-07T10:00:00Z')], reg, 'див. #13070', NOW).manual.length, 1);
  assert.equal(classify([dec(1307, '2026-12-07T10:00:00Z')], reg, 'див. #1307', NOW).done.length, 1);
});

test('render: stale answers give exit 1, fresh ones 0, none prints the all-clear', () => {
  const stale = render(classify([q(1, 'Q-042', 'а', 'так', '2026-12-09T10:00:00Z')], reg, '', NOW), 'o/r');
  assert.equal(stale.code, 1);
  assert.match(stale.text, /Q-042: відкрите → відповідь \(2026-12-09, «а»\): так/u);
  const fresh = render(classify([q(1, 'Q-042', 'а', 'так', '2026-12-10T10:00:00Z')], reg, '', NOW), 'o/r');
  assert.equal(fresh.code, 0);
  assert.equal(render(classify([], reg, '', NOW), 'o/r').text, 'Усі відповіді власника перенесено.');
  const m = render(classify([dec(1307, '2026-12-06T16:00:00Z')], reg, '', NOW), 'o/r', { check: true });
  assert.match(m.text, /не перенесено 1 відповідей, найстаріша 4\.0 днів/u);
});

test('ownerIssues (the dashboard detection) keeps the owner\'s unlabelled marked issue, not a PR', () => {
  const marked = { number: 5, body: `${MARKER}q:Q-001 -->` };
  const got = ownerIssues([{ number: 4, body: '' }], [marked, { number: 6, body: 'x' }, { number: 7, body: MARKER, pull_request: {} }], MARKER);
  assert.deepEqual(got.map((i) => i.number), [4, 5]);
});

test('a superseded answer with a comment goes to the manual list', () => {
  const c = classify([q(1305, 'Q-042', 'а', 'старе', '2026-12-07T10:00:00Z', 'не забути задачу'), q(1381, 'Q-042', 'б', 'нове', '2026-12-10T10:00:00Z')], reg, '', NOW);
  assert.equal(c.propose.length, 0);
  assert.deepEqual(c.manual.map((m) => [m.n, m.why]), [[1381, 'a superseded answer has a comment']]);
});

test('an issue that quotes the marker inside code is not an owner answer', () => {
  const quoted = { number: 1315, created_at: '2026-12-08T10:00:00Z', title: 'Тест', body: 'Тест:\n```js\n<!-- owner-key: q:Q-039 -->\n```\n  <!-- owner-key: q:Q-039 -->' };
  const own = q(1316, 'Q-042', 'а', 'так', '2026-12-09T10:00:00Z');
  assert.deepEqual(ownerIssues([], [quoted, own], MARKER).map((i) => i.number), [1316]);
});

test('«Свій варіант» and «Потрібне уточнення» from the dashboard go to the lead, never as a register edit', () => {
  const ask = { number: 7, created_at: '2026-12-10T10:00:00Z', title: 'Уточнення Q-035', body: '<!-- owner-key: ask:q:Q-035 -->\n<!-- owner-ask Q-035 -->\n**Питання Q-035**\n\n**Потрібне уточнення:** що означає «так»?\n\n_Надіслано з дашборда._' };
  assert.deepEqual([parseIssue(ask).kind, parseIssue(ask).key], ['ask', 'q:Q-035']);
  const own = q(8, 'Q-043', 'own', 'свій варіант (у коментарі)', '2026-12-10T10:00:00Z', 'лише щотижня');
  const c = classify([ask, own], reg, '', NOW);
  assert.equal(c.propose.length, 0);
  assert.deepEqual(c.manual.map((m) => [m.n, m.why]), [[8, 'has an owner comment'], [7, 'clarification asked']]);
});

test('chatMark (owner, 2026-12-10): an answer given in chat reads as an answer everywhere; a pick is proposed, a bare mark goes by hand', () => {
  const pick = chatMark('Q-042', { pick: 'б', text: 'Через   VPN\nлише', day: '2026-12-10' });
  assert.equal(pick.title, 'Відповідь Q-042 (у чаті з ведучим): б');
  assert.deepEqual(pick.labels, ['owner-answer']);
  assert.ok(pick.body.startsWith(`${MARKER}q:Q-042 -->\n`), 'the dashboard key on the first line');
  const bare = chatMark('Q-043', { day: '2026-12-10', title: 'Резервні копії' });
  assert.equal(bare.title, 'Відповідь Q-043 (у чаті з ведучим) — Резервні копії');
  const withC = chatMark('Q-035', { pick: 'а', text: 'так', comment: 'але лише Власник', day: '2026-12-10' });
  const issue = (n, m) => ({ number: n, created_at: '2026-12-10T12:00:00Z', ...m });
  assert.deepEqual([parseIssue(issue(1, pick))].map((p) => [p.kind, p.key, p.letter, p.text, p.comment]), [['q', 'Q-042', 'б', 'Через VPN лише', '']]);
  const own = ownerIssues([], [issue(1, pick), issue(2, bare), issue(3, withC)], MARKER);
  assert.equal(own.length, 3, 'the owner-recent path finds them too (the lead works under the owner account)');
  const c = classify([issue(1, pick), issue(2, bare), issue(3, withC)], reg, '', NOW);
  assert.deepEqual(c.propose.map((r) => proposedEdit(r)), ['Q-042: відкрите → відповідь (2026-12-10, «б»): Через VPN лише (#1)']);
  assert.deepEqual(c.manual.map((r) => [r.n, r.why]), [[2, 'not a simple pick'], [3, 'has an owner comment']]);
  assert.throws(() => chatMark('42', { day: '2026-12-10' }), /question id/u);
  assert.throws(() => chatMark('Q-042', { pick: 'б', day: '2026-12-10' }), /option text/u);
  assert.throws(() => chatMark('Q-042', { pick: 'бв', text: 'x', day: '2026-12-10' }), /one letter/u);
});

test('mark.mjs (review #1412): an upper-case pick is stored lower-case; a flag without a value fails instead of a bare mark', () => {
  assert.match(chatMark('Q-042', { pick: 'Б', text: 'x', day: '2026-12-10' }).body, /<!-- owner-answer Q-042 б -->/u);
  const run = (...a) => spawnSync(process.execPath, [MARK, ...a, '--dry-run'], { encoding: 'utf8' });
  const ok = run('Q-055', '--pick', 'а', '--text', 'OpenStreetMap');
  assert.equal(ok.status, 0);
  assert.match(JSON.parse(ok.stdout).body, /\*\*Відповідь:\*\* а\) OpenStreetMap/u);
  for (const a of [['--pick'], ['--pick', 'а', '--text'], ['--text', '--comment', 'x']]) {
    const r = spawnSync(process.execPath, [MARK, 'Q-055', ...a], { encoding: 'utf8' });
    assert.equal(r.status, 2, a.join(' '));
    assert.match(r.stderr, /needs a value/u);
  }
});

// --apply (automation 4, owner decision 2026-12-12): only simple picks are written; the second run changes nothing
const REG_TEXT = [
  '| Q-034 | Р | family | #225 | Питання? | а) x; б) y | до релізу | відповідь: б (2026-12-06, #1298) |',
  '| Q-035 | Р | family | #225 | Питання? | а) так | до релізу | відкрите |',
  '| Q-042 | Р | cloud | x | Питання? | а) a | до релізу | відкрите |',
  '| Q-043 | Р | cloud | x | Питання? | а) a | до релізу | відкрите |',
  '| Q-044 | Р | cloud | x | Питання? | а) a | до релізу | відкрите (частково) |',
  '| Q-045 | Р | cloud | x | Питання? | а) a | до релізу | відкрите |',
].join('\n');
const proposeOf = (issues, text = REG_TEXT) => classify(issues, parseRegister(text), '', NOW);

test('apply: a simple answer is written into the status cell in the proposed format', () => {
  const c = proposeOf([q(1381, 'Q-042', 'б', 'нове', '2026-12-10T10:00:00Z')]);
  const a = applyEdits(REG_TEXT, c.propose);
  assert.deepEqual(a.applied.map((r) => r.key), ['Q-042']);
  const row = a.text.split('\n').find((l) => l.startsWith('| Q-042 |'));
  assert.equal(row, '| Q-042 | Р | cloud | x | Питання? | а) a | до релізу | відповідь (2026-12-10, «б»): нове (#1381) |');
  assert.equal(a.text.split('\n').filter((l, i) => l !== REG_TEXT.split('\n')[i]).length, 1, 'only that row changed');
});

test('apply: own / ask / comment / decall answers and unknown rows are never written', () => {
  const own = q(8, 'Q-043', 'own', 'свій варіант (у коментарі)', '2026-12-10T10:00:00Z', 'лише щотижня');
  const withC = q(9, 'Q-035', 'а', 'так', '2026-12-10T10:00:00Z', 'але лише Власник');
  const ask = { number: 7, created_at: '2026-12-10T10:00:00Z', title: 'Уточнення', body: '<!-- owner-key: ask:q:Q-045 -->\n**Потрібне уточнення:** що?' };
  const c = proposeOf([own, withC, ask, dec(1307, '2026-12-07T10:00:00Z'), q(10, 'Q-999', 'а', 'так', '2026-12-10T10:00:00Z')]);
  const a = applyEdits(REG_TEXT, c.propose);
  assert.equal(c.propose.length, 0);
  assert.equal(a.applied.length, 0);
  assert.equal(a.text, REG_TEXT);
});

test('apply: a status other than exactly «відкрите», a pipe in the text and a duplicate row are skipped, not edited', () => {
  const issues = [q(1, 'Q-044', 'а', 'так', '2026-12-10T10:00:00Z'), q(2, 'Q-045', 'б', 'а | б', '2026-12-10T10:00:00Z')];
  const a = applyEdits(REG_TEXT, proposeOf(issues).propose);
  assert.equal(a.text, REG_TEXT);
  assert.deepEqual(a.skipped.map((s) => [s.key, s.why]), [['Q-044', 'status is not exactly «відкрите»'], ['Q-045', 'option text has a table separator']]);
  const dup = `${REG_TEXT}\n| Q-042 | Р | cloud | x | Питання? | а) a | до релізу | відкрите |`;
  const d = applyEdits(dup, proposeOf([q(3, 'Q-042', 'а', 'так', '2026-12-10T10:00:00Z')], dup).propose);
  assert.equal(d.text, dup);
  assert.equal(d.skipped[0].why, 'register row not unique');
});

test('apply is idempotent: the second run proposes nothing and leaves the text identical', () => {
  const issues = [q(1381, 'Q-042', 'б', 'нове', '2026-12-10T10:00:00Z'), q(1382, 'Q-043', 'а', 'так', '2026-12-10T11:00:00Z')];
  const first = applyEdits(REG_TEXT, proposeOf(issues).propose);
  assert.equal(first.applied.length, 2);
  const again = proposeOf(issues, first.text);
  assert.equal(again.propose.length, 0);
  assert.equal(again.done.length, 2);
  assert.equal(applyEdits(first.text, again.propose).text, first.text);
});

test('prBody: question ids and issue links only, no issue text', () => {
  const c = proposeOf([q(1381, 'Q-042', 'б', 'СЕКРЕТНИЙ ТЕКСТ ВІДПОВІДІ', '2026-12-10T10:00:00Z')]);
  const body = prBody(c.propose, 'o/r', '2026-12-12');
  assert.match(body, /- Q-042, «б»: https:\/\/github\.com\/o\/r\/issues\/1381/u);
  assert.doesNotMatch(body, /СЕКРЕТНИЙ/u);
  assert.match(body, /^Вид роботи: накладні$/mu);
  assert.match(body, /^SP: 1 \(P10 1 · P50 4 · P90 12 рядків\)$/mu);
});

test('prBody: passes the description check lines «Напрям» and «Рядок плану» (АН-2, АН-3)', () => {
  const body = prBody([], 'o/r', '2026-12-20');
  assert.equal(readDirection(body).value, 'Планування');
  assert.deepEqual(planProblems(body), []);
});

test('prBody: «Напрям: Планування» matches the files the bot PR changes (АН-2 against files; review #2091)', () => {
  const body = prBody([], 'o/r', '2026-12-20');
  assert.deepEqual(directionProblems(body, [{ filename: 'docs/plans/owner-questions-later.md', additions: 3, deletions: 1 }]), []);
});

test('apply (security review #1676): only an issue the owner opened himself is written — not another login, not via a GitHub App', () => {
  const owner = q(1381, 'Q-042', 'б', 'нове', '2026-12-10T10:00:00Z');
  const other = { ...q(1382, 'Q-043', 'а', 'так', '2026-12-10T10:00:00Z'), user: { login: 'someone-else' } };
  const viaApp = { ...q(1383, 'Q-035', 'а', 'так', '2026-12-10T10:00:00Z'), performed_via_github_app: { slug: 'claude' } };
  const noUser = { ...q(1384, 'Q-045', 'а', 'так', '2026-12-10T10:00:00Z'), user: undefined };
  const a = applyEdits(REG_TEXT, proposeOf([owner, other, viaApp, noUser]).propose);
  assert.deepEqual(a.applied.map((r) => r.key), ['Q-042']);
  assert.deepEqual(a.skipped.map((s) => [s.key, s.why]).sort(), [
    ['Q-035', 'issue not opened by the owner'], ['Q-043', 'issue not opened by the owner'], ['Q-045', 'issue not opened by the owner'],
  ]);
  assert.equal(a.text.split('\n').filter((l, i) => l !== REG_TEXT.split('\n')[i]).length, 1, 'only the owner row changed');
});

test('apply (security review #1676): a pick that is not one lower-case letter is skipped (it reaches the table and the PR body)', () => {
  const bad = ['а|б', '@x', 'аб', '<!--'].map((l, k) => q(1390 + k, 'Q-042', l, 'так', '2026-12-10T10:00:00Z'));
  for (const i of bad) {
    const a = applyEdits(REG_TEXT, proposeOf([i]).propose);
    assert.equal(a.text, REG_TEXT, i.body);
    assert.equal(a.skipped[0].why, 'pick is not one letter');
  }
});
