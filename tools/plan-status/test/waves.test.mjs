// PRC-02 (owner, 2026-12-15): after a merge the «Статус» of the plan row named in the PR body shows «злито (#N)»
// without a person editing the plan; a divergence from the merge history is a warning, never an error.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyWaveStatuses, collectLinks, isManaged, planRowRef, rowStatus } from '../waves.mjs';

const INDEX = fileURLToPath(new URL('../index.mjs', import.meta.url));
const ok = (body) => planRowRef(body);

// ---- the «Рядок плану» line ----
test('planRowRef: «wave-N.md №R» (with or without the path, the №, a part) names the row', () => {
  assert.deepEqual(ok('Рядок плану: wave-8.md №6'), { state: 'ok', file: 'wave-8.md', row: '6', part: null, of: null });
  assert.deepEqual(ok('- **Рядок плану:** docs/plans/wave-10.md 12'), { state: 'ok', file: 'wave-10.md', row: '12', part: null, of: null });
  assert.deepEqual(ok('x\nРядок плану: wave-8.md №11 (частина 1 з 3)\n'), { state: 'ok', file: 'wave-8.md', row: '11', part: 1, of: 3 });
  assert.equal(ok('Рядок плану: wave-8.md №3 (G0в, частина 2; текст)').part, 2);
});

test('planRowRef: a body without the line is «none»; a plan that is not managed is «other»', () => {
  assert.equal(ok('## Requirement\nnothing here').state, 'none');
  assert.equal(ok(null).state, 'none');
  assert.equal(ok('Рядок плану: немає (пакет журналу)').state, 'other');
  assert.equal(ok('Рядок плану: wave-7.md №4').state, 'other', 'waves before 8 are not managed');
  assert.equal(ok('Рядок плану: poc-wave-9.md №4').state, 'other');
  assert.equal(ok('Рядок плану: release-main-flows.md №G5').state, 'other');
});

test('planRowRef: malformed lines (no row, a card id, two lines) are reported, not guessed', () => {
  assert.equal(ok('Рядок плану: wave-8.md (статус)').state, 'malformed');
  assert.equal(ok('Рядок плану: wave-8.md G20').state, 'malformed');
  assert.equal(ok('Рядок плану: wave-8.md №').state, 'malformed');
  assert.equal(ok('Рядок плану: wave-8.md №6\nРядок плану: wave-8.md №7').state, 'malformed');
  assert.equal(ok('Рядок плану: wave-8.md №6x').state, 'malformed', 'a row number glued to letters');
});

test('planRowRef: strict file name — look-alike names, a comment and a code fence name no row', () => {
  for (const name of ['xwave-8.md', 'wave-8.mdx', 'wave-8.md.bak', 'wave-888.md', 'my-wave-8.md', 'wave-08x.md']) {
    assert.notEqual(ok(`Рядок плану: ${name} №6`).state, 'ok', name);
  }
  assert.equal(ok('<!-- Рядок плану: wave-8.md №6 -->').state, 'none');
  assert.equal(ok('```\nРядок плану: wave-8.md №6\n```').state, 'none');
  assert.equal(isManaged('wave-8.md'), true);
  assert.equal(isManaged('wave-7.md'), false);
  assert.equal(isManaged('poc-wave-8.md'), false);
  assert.equal(isManaged('wave-8.md.bak'), false);
});

test('planRowRef: a very long line is read in linear time', () => {
  const t = Date.now();
  assert.equal(ok(`Рядок плану: wave-8.md №6 ${'(частина '.repeat(20000)}`).state, 'ok');
  assert.ok(Date.now() - t < 1000);
});

// ---- links from merged PR bodies ----
test('collectLinks: only merged PRs count; unreadable lines are noted; a missing line is silent', () => {
  const merged = new Map([[10, 'a (#10)'], [11, 'b (#11)'], [12, 'c (#12)'], [13, 'd (#13)']]);
  const prs = [
    { number: 10, body: 'Рядок плану: wave-8.md №4' },
    { number: 11, body: 'no line' },
    { number: 12, body: 'Рядок плану: wave-8.md G20' },
    { number: 99, body: 'Рядок плану: wave-8.md №4' }, // not on main
    { number: 13, body: 'Рядок плану: wave-8.md №4 (частина 1 з 2)' },
  ];
  const { links, notes } = collectLinks(prs, merged);
  assert.deepEqual(links.get('wave-8.md#4'), [{ pr: 10, closes: true }, { pr: 13, closes: false }]);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /#12/);
});

// ---- the status of a row ----
const M = (...n) => new Map(n.map((x) => [x, `s (#${x})`]));
test('rowStatus: a merged PR with no «частина» closes the row: «злито (#N)»', () => {
  assert.equal(rowStatus(undefined, [{ pr: 20, closes: true }], M(20), 'не почато'), 'злито (#20)');
});
test('rowStatus: a part that is not the last one gives «частково: злито #N», the last one closes', () => {
  assert.equal(rowStatus(undefined, [{ pr: 20, closes: false }], M(20), 'не почато'), 'частково: злито #20');
  assert.equal(rowStatus(undefined, [{ pr: 20, closes: false }, { pr: 21, closes: true }], M(20, 21), 'x'), 'злито (#20, #21)');
});
test('rowStatus: no PR names the row — null, the hand wording stays', () => {
  assert.equal(rowStatus(undefined, [], M(), 'не почато'), null);
  assert.equal(rowStatus({ prs: [5], done: true }, [], M(), 'злито (#5)'), null, 'listed PR not on main: nothing to show');
});
test('rowStatus: plan PRs keep their order, new ones follow in numeric order; a PR already in the plan does not close', () => {
  const cell = 'частково: злито #7, #3; лишилось #30, #31 (доробки)';
  assert.equal(rowStatus({ prs: [7, 3], done: false }, [{ pr: 3, closes: true }, { pr: 9, closes: false }], M(7, 3, 9, 30), cell),
    'частково: злито #7, #3, #9, #30; лишилось #31 (доробки)');
  assert.equal(rowStatus({ prs: [7, 3], done: false }, [], M(7, 3, 30, 31), cell), 'злито (#7, #3, #30, #31)', 'every PR of «лишилось» is on main');
});
test('rowStatus: a tail with no PR numbers waits for a new closing PR', () => {
  const cell = 'частково: злито #1, #2; лишилось IMP-03 AC 3 (issue немає)';
  assert.equal(rowStatus({ prs: [1, 2], done: false }, [], M(1, 2), cell), 'частково: злито #1, #2; лишилось IMP-03 AC 3 (issue немає)');
  assert.equal(rowStatus({ prs: [1, 2], done: false }, [{ pr: 40, closes: true }], M(1, 2, 40), cell), 'злито (#1, #2, #40)');
});
test('rowStatus: a plan row marked done whose PR left main is shown as partial, not done', () => {
  assert.equal(rowStatus({ prs: [1, 2], done: true }, [], M(1), 'злито (#1, #2)'), 'частково: злито #1');
});

test('rowStatus: a hand cell «зроблено: злито #…» (or «PR #…») with no «лишилось» tail stays closed', () => {
  assert.equal(rowStatus(undefined, [], M(1, 2), 'зроблено: злито #1, #2'), 'злито (#1, #2)');
  assert.equal(rowStatus(undefined, [], M(1860), 'PR #1860'), 'злито (#1860)');
  assert.equal(rowStatus(undefined, [{ pr: 3, closes: true }], M(1, 2, 3), 'зроблено: злито #1, #2'), 'злито (#1, #2, #3)');
});
test('rowStatus: a done hand cell becomes partial only for a new part that is not the last, or a tail, or a PR off main', () => {
  assert.equal(rowStatus(undefined, [{ pr: 3, closes: false }], M(1, 3), 'зроблено: злито #1'), 'частково: злито #1, #3');
  assert.equal(rowStatus(undefined, [], M(1), 'зроблено: злито #1; лишилось #9'), 'частково: злито #1; лишилось #9');
  assert.equal(rowStatus(undefined, [], M(1), 'зроблено: злито #1, #2'), 'частково: злито #1');
});

// ---- the plan text ----
const PLAN = `# wave
| # | PR | Що | Статус | Клас |
| --- | --- | --- | --- | --- |
| 1 | G1 | a | не почато | x |
| 2 | G2 | b | злито (#5) | x |
| 3 | G3 | c | не почато | x |
| 4 | G4 | d \\| e | частково: злито #6; лишилось #8 (хвіст) | x |

| Дата | Рядок | SP |
| --- | --- | --- |
| 1 | 2 | 3 |
`;
const ctx = (extra = {}) => ({ merged: M(5, 6, 8, 20), links: new Map(), legacy: { 'wave-8.md': { 2: { prs: [5], done: true }, 4: { prs: [6], done: false } } }, ...extra });

test('applyWaveStatuses: writes the status of rows with merge history; other cells, other tables and other rows are untouched', () => {
  const links = new Map([['wave-8.md#1', [{ pr: 20, closes: true }]]]);
  const r = applyWaveStatuses(PLAN, 'wave-8.md', ctx({ links }));
  const lines = r.md.split('\n');
  assert.equal(lines[3], '| 1 | G1 | a | злито (#20) | x |');
  assert.equal(lines[4], '| 2 | G2 | b | злито (#5) | x |');
  assert.equal(lines[5], '| 3 | G3 | c | не почато | x |', 'no history: hand wording stays');
  assert.equal(lines[6], '| 4 | G4 | d \\| e | злито (#6, #8) | x |', 'the tail PR merged: the row closes');
  assert.equal(lines.at(-2), '| 1 | 2 | 3 |', 'a table without «Статус» is not a plan table');
  assert.equal(r.changes.length, 2);
  assert.equal(applyWaveStatuses(r.md, 'wave-8.md', ctx({ links })).changes.length, 0, 'idempotent');
});

test('applyWaveStatuses: a divergence is explained (done without a PR, not on main, merged but not listed)', () => {
  const plan = PLAN.replace('| 3 | G3 | c | не почато |', '| 3 | G3 | c | злито |').replace('| 2 | G2 | b | злито (#5) |', '| 2 | G2 | b | злито (#99) |');
  const links = new Map([['wave-8.md#3', [{ pr: 20, closes: true }]], ['wave-8.md#2', [{ pr: 8, closes: true }]]]);
  const text = applyWaveStatuses(plan, 'wave-8.md', ctx({ links, legacy: {} })).changes.join('\n');
  assert.match(text, /row 3: .*marked «злито» but no PR is named/);
  assert.match(text, /row 2: .*lists #99, not on main/);
  assert.match(text, /row 2: .*#8 name the row but the status does not list them/);
});

// ---- the command ----
const PLAN3 = PLAN.split('\n').filter((l) => !l.startsWith('| 4 |')).join('\n'); // row 4 names PRs this fixture repo never merged
function repo(plan = PLAN3, sources = { files: {}, releases: {}, waves: { 'wave-8.md': { 2: { prs: [5], done: true } } } }) {
  const root = mkdtempSync(join(tmpdir(), 'plan-waves-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  mkdirSync(join(root, 'docs/plans'), { recursive: true });
  writeFileSync(join(root, 'docs/plans/status-sources.json'), JSON.stringify(sources));
  writeFileSync(join(root, 'docs/plans/wave-8.md'), plan);
  writeFileSync(join(root, 'cov.md'), '');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
  git('commit', '-q', '--allow-empty', '-m', 'row 2 (#5)');
  git('commit', '-q', '--allow-empty', '-m', 'row 1 delivered (#20)');
  return { root, git, plan: join(root, 'docs/plans/wave-8.md') };
}
const run = (root, prs, ...args) => {
  if (prs !== null) writeFileSync(join(root, 'prs.jsonl'), prs);
  const wrapper = join(root, 'run.mjs');
  writeFileSync(wrapper, `import { run } from ${JSON.stringify(INDEX)};\nconst err = []; const out = [];\nconst code = run(process.argv.slice(2), { root: ${JSON.stringify(root)}, log: (m) => out.push(m), err: (m) => err.push(m) });\nconsole.log(JSON.stringify({ code, out, err }));\n`);
  return JSON.parse(execFileSync('node', [wrapper, '--coverage-file', join(root, 'cov.md'), ...(prs === null ? [] : ['--prs-file', join(root, 'prs.jsonl')]), ...args], { encoding: 'utf8' }));
};
const jl = (...o) => o.map((x) => JSON.stringify(x)).join('\n') + '\n';

test('command: after the merge, --write puts «злито (#N)» into the row the PR body names', () => {
  const { root, plan } = repo();
  const r = run(root, jl({ number: 20, body: 'SP: 1\nРядок плану: wave-8.md №1' }), '--write');
  assert.equal(r.code, 0, r.err.join('\n'));
  assert.match(readFileSync(plan, 'utf8'), /\| 1 \| G1 \| a \| злито \(#20\) \|/);
  assert.equal(run(root, jl({ number: 20, body: 'Рядок плану: wave-8.md №1' })).err.length, 0, 'now in step');
});

test('command: a PR body without a «Рядок плану» line changes nothing', () => {
  const { root, plan } = repo();
  const before = readFileSync(plan, 'utf8');
  const r = run(root, jl({ number: 20, body: 'SP: 1 (P10 1 · P50 1 · P90 1 рядків)' }), '--write');
  assert.equal(r.code, 0);
  assert.equal(readFileSync(plan, 'utf8'), before);
});

test('command: a malformed «Рядок плану» line changes nothing and is warned about', () => {
  const { root, plan } = repo();
  const before = readFileSync(plan, 'utf8');
  const r = run(root, jl({ number: 20, body: 'Рядок плану: wave-8.md G1' }), '--write');
  assert.equal(r.code, 0);
  assert.equal(readFileSync(plan, 'utf8'), before);
  assert.match(r.err.join('\n'), /::warning::#20: unreadable «Рядок плану» line/);
});

test('command: a PR that is not on main (open or closed unmerged) does not mark the row', () => {
  const { root, plan } = repo();
  const before = readFileSync(plan, 'utf8');
  run(root, jl({ number: 21, body: 'Рядок плану: wave-8.md №1' }), '--write');
  assert.equal(readFileSync(plan, 'utf8'), before);
});

test('check: a merged PR naming a row that is not marked is a warning, exit 0, file untouched', () => {
  const { root, plan } = repo();
  const before = readFileSync(plan, 'utf8');
  const r = run(root, jl({ number: 20, body: 'Рядок плану: wave-8.md №1' }));
  assert.equal(r.code, 0, 'a warning never fails');
  assert.match(r.err.join('\n'), /::warning file=docs\/plans\/wave-8\.md::.*row 1: .*#20 name the row/);
  assert.equal(readFileSync(plan, 'utf8'), before);
});

test('check: a row marked done with no merged PR is a warning', () => {
  const { root } = repo(PLAN3.replace('| 3 | G3 | c | не почато |', '| 3 | G3 | c | злито |'));
  const r = run(root, jl({ number: 20, body: 'Рядок плану: wave-8.md №1' }), '--write');
  assert.equal(r.code, 0);
  assert.match(r.err.join('\n'), /row 3: .*marked «злито» but no PR is named/);
});

test('check: without --prs-file the wave plans are not looked at; with --base (PR mode) neither', () => {
  const { root } = repo();
  const r = run(root, null);
  assert.deepEqual(r.err, []);
  assert.equal(run(root, jl({ number: 20, body: 'Рядок плану: wave-8.md №1' }), '--base', 'HEAD~1').err.length, 0);
});

test('--prs-file that is not one JSON object per line is refused (exit 2)', () => {
  const { root } = repo();
  assert.equal(run(root, 'not json\n').code, 2);
  assert.equal(run(root, jl({ body: 'no number' })).code, 2);
  assert.match(run(root, '{bad\n').err.join('\n'), /--prs-file .*one JSON object/);
});
