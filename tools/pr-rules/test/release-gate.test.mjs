// Створено: 2026-12-18
// plan-release §4a (owner, 2026-12-18; «а) Нові PR чекають»): a code PR of a wave whose release has not passed
// «Перед стартом», or whose row 3 PR is not merged, fails the description check; PRs created before the start day,
// docs-only PRs, «поза планом», poc waves and waves without a release key are not gated. Fakes for readFile/isMerged.
// Run: node --test tools/pr-rules
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gateApplies, RELEASE_GATE_START, releaseGateProblems, waveRelease } from '../lib/release-gate.mjs';

const NEW = '2026-12-19T10:00:00Z';
const OLD = '2026-12-18T20:00:00Z';
const CODE = [{ filename: 'apps/web/src/x.tsx' }, { filename: 'docs/plans/wave-8.md' }];
const DOCS = [{ filename: 'docs/requirements/bud/BUD-01.md' }, { filename: 'design/boards/x.json' }];
const card = (states, row3 = '#100') =>
  ['# Реліз', '', '## Перед стартом', '', '| № | Пункт | Стан | Доказ |', '|---|---|---|---|', ...states.map((s, i) => `| ${i + 1} | Пункт ${i + 1} | ${s} | ${i === 2 ? row3 : 'доказ'} |`), ''].join('\n');
const PASSED = card(['так', 'так', 'так', 'так', 'так', 'не стосується — немає']);
const WAITING = card(['так', 'ні', 'ні', 'так', 'ні', 'так']);
const repo = (files) => async (p) => files[p] ?? null;
const FILES = (release) => ({
  'docs/plans/wave-8.md': '# Хвиля 8: план PR (реліз main-flows «Головні флоу»)\n',
  'docs/plans/wave-12.md': '# Хвиля 12: план PR (поза релізом cloud, після релізу імпорту: чеки листом)\n',
  'docs/plans/wave-13.md': '# Хвиля 13: план PR (процесний мікрореліз «Аналітика розробки», позначка dev-analytics)\n',
  'docs/plans/wave-5.md': '# Хвиля 5: план PR\n',
  'docs/plans/release-main-flows.md': release,
  'docs/plans/release-dev-analytics.md': card(['так', 'не стосується — немає зрізів', 'не стосується — лише картка', 'так', 'так', 'так'], ''),
});
const run = (body, opts = {}) => {
  const { files = CODE, createdAt = NEW } = opts;
  const release = 'release' in opts ? opts.release : WAITING;
  const merged = 'merged' in opts ? opts.merged : true;
  const asked = [];
  const notices = [];
  const p = releaseGateProblems({ body, files, createdAt, readFile: repo(FILES(release)), isMerged: async (n) => (asked.push(n), merged), notice: (m) => notices.push(m) });
  return p.then((problems) => ({ problems, asked, notices }));
};

describe('plan-release §4a: the release gate of the description check', () => {
  it('starts on its day: a PR created before it is not gated', async () => {
    assert.equal(RELEASE_GATE_START, '2026-12-19T00:00:00Z');
    assert.equal(gateApplies(OLD), false);
    assert.equal(gateApplies(undefined), false);
    assert.deepEqual((await run('Рядок плану: wave-8.md №3', { createdAt: OLD })).problems, []);
  });
  it('a docs-only PR (docs/, design/) is not gated', async () => {
    assert.deepEqual((await run('Рядок плану: wave-8.md №3', { files: DOCS })).problems, []);
  });
  it('«поза планом», a poc wave, wave-12 «поза релізом cloud» and a wave without a key are not gated', async () => {
    for (const line of ['Рядок плану: поза планом', 'Рядок плану: poc-wave-2.md №1', 'Рядок плану: wave-12.md №4', 'Рядок плану: wave-5.md №2']) {
      assert.deepEqual((await run(line)).problems, [], line);
    }
    assert.equal(waveRelease('# Хвиля 12: план PR (поза релізом cloud, після релізу імпорту)'), null);
    assert.equal(waveRelease('# Хвиля 13: план PR (процесний мікрореліз «Аналітика розробки», позначка dev-analytics)'), 'dev-analytics');
  });
  it('a wave-8 code PR is blocked while main-flows has not passed; the message names the rows (EN / UK)', async () => {
    const [p, ...rest] = (await run('- **Рядок плану:** docs/plans/wave-8.md №3')).problems;
    assert.deepEqual(rest, []);
    assert.match(p, /wave-8\.md belongs to release main-flows, which has not passed «Перед стартом» in docs\/plans\/release-main-flows\.md \(rows 2, 3, 5 are not «так»\)/);
    assert.match(p, /plan-release §4a/);
    assert.match(p, /Хвиля wave-8\.md належить релізу main-flows/);
  });
  it('a missing card or a malformed table blocks too', async () => {
    assert.match((await run('Рядок плану: wave-8.md №3', { release: undefined })).problems[0], /\(no release card\)/);
    assert.match((await run('Рядок плану: wave-8.md №3', { release: '# Реліз\n' })).problems[0], /no section «## Перед стартом»/);
  });
  it('a passed card with a merged row 3 PR passes; unmerged blocks; unknown is a notice', async () => {
    const ok = await run('Рядок плану: wave-8.md №3', { release: PASSED });
    assert.deepEqual(ok, { problems: [], asked: [100], notices: [] });
    const open = await run('Рядок плану: wave-8.md №3', { release: PASSED, merged: false });
    assert.match(open.problems.join(), /Release main-flows: row 3 of «Перед стартом» names #100, which is not merged/);
    const unknown = await run('Рядок плану: wave-8.md №3', { release: PASSED, merged: undefined });
    assert.deepEqual(unknown.problems, []);
    assert.match(unknown.notices.join(), /#100 .* was not checked here/);
  });
  it('row 3 naming several sweep PRs: every one must be merged', async () => {
    const release = card(['так', 'так', 'так', 'так', 'так', 'так'], '#10 (G0а), #11 (G0б), #12 (G0в)');
    const r = await releaseGateProblems({ body: 'Рядок плану: wave-8.md №5', files: CODE, createdAt: NEW, readFile: repo(FILES(release)), isMerged: async (n) => n !== 11 });
    assert.equal(r.length, 1);
    assert.match(r[0], /names #11, which is not merged/);
  });
  it('a plan line naming a wave file that does not exist at the base blocks (wave-99, wave-08)', async () => {
    for (const w of ['99', '08']) {
      const r = await run(`Рядок плану: wave-${w}.md №1`, { release: PASSED });
      assert.equal(r.problems.length, 1);
      assert.match(r.problems[0], new RegExp(`wave-${w}\\.md does not exist at the base`));
    }
    assert.deepEqual((await run('Рядок плану: wave-99.md №1', { files: DOCS })).problems, []);
  });
  it('row 3 «не стосується» needs no merged PR (dev-analytics)', async () => {
    const r = await run('Рядок плану: wave-13.md №5');
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.asked, []);
  });
  it('a plan line inside a comment or code fence is not read', async () => {
    assert.deepEqual((await run('<!-- Рядок плану: wave-8.md №3 -->\n```\nРядок плану: wave-8.md №3\n```')).problems, []);
  });
});

describe('ПРЛ-16: row 3 of «Перед стартом» blocks while `--release <key>` finds errors', () => {
  const gate = (qualityErrors, release = PASSED, body = 'Рядок плану: wave-8.md №3') => {
    const notices = [];
    const asked = [];
    return releaseGateProblems({ body, files: CODE, createdAt: NEW, readFile: repo(FILES(release)), isMerged: async () => true, qualityErrors: async (k) => (asked.push(k), qualityErrors(k)), notice: (m) => notices.push(m) }).then((problems) => ({ problems, asked, notices }));
  };
  it('ПРЛ-16 AC1: an error in the requirements of the release turns a code PR of its wave red (EN / UK)', async () => {
    const r = await gate(() => 3);
    assert.deepEqual(r.asked, ['main-flows']);
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /Release main-flows: row 3 of «Перед стартом» says «так», but `req-check --release main-flows` finds 3 errors/);
    assert.match(r.problems[0], /Реліз main-flows: рядок 3 .* помилок: 3/);
  });
  it('ПРЛ-16 AC2: with the errors fixed the same check is green', async () => {
    let errors = 2;
    assert.equal((await gate(() => errors)).problems.length, 1);
    errors = 0;
    assert.deepEqual((await gate(() => errors)).problems, []);
  });
  it('ПРЛ-16: the check cannot run → red; unknown count → notice; docs-only and row 3 «не стосується» ask nothing', async () => {
    const boom = await gate(() => { throw new Error('no views'); });
    assert.match(boom.problems[0], /`req-check --release main-flows` cannot run \(no views\)/);
    const unknown = await gate(() => undefined);
    assert.deepEqual(unknown.problems, []);
    assert.match(unknown.notices.join(), /was not run here/);
    const na = await releaseGateProblems({ body: 'Рядок плану: wave-13.md №5', files: CODE, createdAt: NEW, readFile: repo(FILES(PASSED)), isMerged: async () => true, qualityErrors: async () => { throw new Error('asked'); } });
    assert.deepEqual(na, []);
    const docs = await releaseGateProblems({ body: 'Рядок плану: wave-8.md №3', files: DOCS, createdAt: NEW, readFile: repo(FILES(PASSED)), isMerged: async () => true, qualityErrors: async () => 5 });
    assert.deepEqual(docs, []);
  });
  it('ПРЛ-16: evidence «PR вичищення #N злито» stays: 0 errors with an unmerged PR still blocks', async () => {
    const r = await releaseGateProblems({ body: 'Рядок плану: wave-8.md №3', files: CODE, createdAt: NEW, readFile: repo(FILES(PASSED)), isMerged: async () => false, qualityErrors: async () => 0 });
    assert.match(r.join(), /names #100, which is not merged/);
  });
  it('ПРЛ-16 (security review #1965): one error is enough; a count that is not a number fails closed', async () => {
    assert.equal((await gate(() => 1)).problems.length, 1);
    for (const bad of [NaN, null, -1, '0', 1.5]) assert.equal((await gate(() => bad)).problems.length, 1, String(bad));
  });

});
