// PRC-02 (owner, 2026-12-12): the generated status tables. Pure rules on fixtures, then the command on a throwaway git
// repository (a stale table fails, --write fixes it, the error names the command).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { run as runCli } from '../index.mjs';
import { readDirection, planProblems, directionProblems } from '../../pr-rules/lib/direction-line.mjs';
import { applyBlocks, mergedPrs, parseCoverage, planRows, renderExit, rowsByTag, rowsExplicit } from '../lib.mjs';

const INDEX = fileURLToPath(new URL('../index.mjs', import.meta.url));
const COVERAGE = `## Per release

| Release | Slices | FR covered | AC covered | EC covered |
| --- | ---: | ---: | ---: | ---: |
| PoC | 3 | 9 / 10 (90 %) | 5 / 5 (100 %) | 1 / 1 (100 %) |
| MVP | 2 | 0 / 4 (0 %) | 0 / 0 (—) | 0 / 0 (—) |

## Slices with tests

| Slice | FR | AC | EC | Not covered |
| --- | ---: | ---: | ---: | --- |
| acc-01@PoC | 5/5 | 3/3 | 1/1 | — |
| acc-06@PoC | 4/5 | 2/2 | 0/0 | FR4 |
| acc-06@MVP | 0/4 | 0/0 | 0/0 | FR1, FR2 |
`;
const SUBJECTS = ['ARC-03: today(space) (#1341)', 'PRC-02: G8 ч. 2 — rules (#1621)', 'IMP-08: G12а tile (#1595)', 'no number here', 'Merge x (#12) now'];

test('mergedPrs: only a squash subject ending in (#N) counts', () => {
  assert.deepEqual([...mergedPrs(SUBJECTS).keys()], [1341, 1621, 1595]);
});

test('parseCoverage: items per release and the items no test names', () => {
  const c = parseCoverage(COVERAGE);
  assert.deepEqual(c.perRelease.get('PoC'), { covered: 15, total: 16 });
  assert.deepEqual(c.uncovered.get('PoC'), ['acc-06 FR4']);
  assert.deepEqual(c.uncovered.get('MVP'), ['acc-06 FR1', 'acc-06 FR2']);
});

test('planRows: only tables headed «#»; a reuse table that repeats row ids is not a plan', () => {
  const md = ['| # | PR | x |', '| --- | --- | --- |', '| G8 | Rules | a |', '| G12а | Tile | a |', '', '| Рядок | Що | Рівень |', '| --- | --- | --- |', '| G8 | reuse | high |'].join('\n');
  assert.deepEqual(planRows(md, 'G\\d+[а-яa-z]?').map((r) => r.id), ['G8', 'G12а']);
});

test('rowsByTag: G1 is not G12а; a row with no PR says so; completeness is never claimed', () => {
  const md = ['| # | PR | x |', '| --- | --- | --- |', '| G1 | Draft | a |', '| G8 | Rules | a |', '| G12а | Tile | a |', '| G4 | Undo | a |'].join('\n');
  const rows = rowsByTag(md, mergedPrs(SUBJECTS), { idPattern: 'G\\d+[а-яa-z]?' });
  assert.deepEqual(rows.map((r) => [r.id, r.prs, r.complete]), [['G1', [], null], ['G8', [1621], null], ['G12а', [1595], null], ['G4', [], null]]);
});

test('rowsExplicit: done only when every listed PR is on main', () => {
  const rows = rowsExplicit([{ id: '1', what: 'a', prs: [1341, 1621] }, { id: '2', what: 'b', prs: [1341, 9999] }, { id: '3', what: 'c', prs: [9999] }], mergedPrs(SUBJECTS));
  assert.deepEqual(rows.map((r) => r.complete), [true, false, false]);
});

const ctx = (over = {}) => ({
  merged: mergedPrs(SUBJECTS), tags: new Set(), coverage: parseCoverage(COVERAGE), owner: [{ n: 2, at: '2026-12-10', issue: 1454 }],
  rows: [{ id: '178', what: 'x', prs: [1341] }], ...over,
});
const cfg = { conditions: [
  { text: '1. tests', source: { type: 'coverage', release: 'PoC' } },
  { text: '2. owner', source: { type: 'owner', n: 2 } },
  { text: '3. owner', source: { type: 'owner', n: 3 } },
  { text: '4. rows', source: { type: 'rows', rows: ['178'] } },
] };

test('renderExit: «N із M» is computed, an unmet condition says why, a manual claim cannot be typed', () => {
  const out = renderExit('poc', cfg, ctx());
  assert.match(out, /Умов виконано: \*\*2 із 4\*\*/);
  assert.match(out, /не виконано: покрито тестами 15 із 16 пунктів PoC; без тесту: acc-06 FR4/);
  assert.match(out, /виконано: підтвердив власник 10\.12 \(#1454\)/);
  assert.match(out, /не виконано: власник ще не підтвердив/);
  assert.match(out, /Тег `release-poc`: немає/);
  assert.match(renderExit('poc', cfg, ctx({ tags: new Set(['release-poc']) })), /Тег `release-poc`: є/);
});

test('applyBlocks: rewrites between the markers, keeps the rest, rejects unbalanced markers', () => {
  const sources = { files: { 'a.md': { rows: [{ id: '1', what: 'one', prs: [1341] }] } } };
  const md = 'before\n<!-- generated:status:start rows explicit -->\nhand-written «не почато»\n<!-- generated:status:end -->\nafter\n';
  const out = applyBlocks(md, 'a.md', { ...ctx(), sources });
  assert.match(out, /^before\n<!-- generated:status:start rows explicit -->\n\nРядків: 1;/);
  assert.match(out, /\| 1 \| one \| #1341 \| злито \|/);
  assert.ok(!out.includes('не почато'));
  assert.ok(out.endsWith('<!-- generated:status:end -->\nafter\n'));
  assert.equal(applyBlocks(out, 'a.md', { ...ctx(), sources }), out, 'idempotent');
  assert.throws(() => applyBlocks('<!-- generated:status:start rows explicit -->\nx', 'a.md', { ...ctx(), sources }), /not closed/);
  assert.throws(() => applyBlocks('x\n<!-- generated:status:end -->', 'a.md', { ...ctx(), sources }), /without start/);
  assert.throws(() => applyBlocks('<!-- generated:status:start nope -->\n<!-- generated:status:end -->', 'a.md', { ...ctx(), sources }), /unknown generated block/);
});

// ---- the command on a throwaway repository ----
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'plan-status-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  mkdirSync(join(root, 'docs/plans'), { recursive: true });
  writeFileSync(join(root, 'docs/plans/status-sources.json'), JSON.stringify({ files: { 'docs/plans/p.md': { rows: [{ id: '1', what: 'row one', prs: [7] }] } }, releases: {} }));
  writeFileSync(join(root, 'docs/plans/p.md'), '# p\n<!-- generated:status:start rows explicit -->\n<!-- generated:status:end -->\n');
  writeFileSync(join(root, 'cov.md'), COVERAGE);
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
  return { root, git };
}
const run = (root, ...args) => {
  // index.mjs reads the repository it lives in; the test passes the throwaway root through a tiny wrapper.
  const wrapper = join(root, 'run.mjs');
  writeFileSync(wrapper, `import { run } from ${JSON.stringify(INDEX)};\nconst err = []; const out = [];\nconst code = run(process.argv.slice(2), { root: ${JSON.stringify(root)}, log: (m) => out.push(m), err: (m) => err.push(m) });\nconsole.log(JSON.stringify({ code, out, err }));\n`);
  return JSON.parse(execFileSync('node', [wrapper, '--coverage-file', join(root, 'cov.md'), ...args], { encoding: 'utf8' }));
};

test('command: a stale table fails with the regenerate command; --write fixes it; a merged PR changes the table', () => {
  const { root, git } = repo();
  let r = run(root);
  assert.equal(r.code, 1);
  assert.match(r.err.join('\n'), /node tools\/plan-status\/index\.mjs --write/);
  r = run(root, '--write');
  assert.equal(r.code, 0);
  assert.match(readFileSync(join(root, 'docs/plans/p.md'), 'utf8'), /\| 1 \| row one \| — \| не злито \|/);
  assert.equal(run(root).code, 0, 'up to date');
  git('commit', '-q', '--allow-empty', '-m', 'row one delivered (#7)');
  r = run(root);
  assert.equal(r.code, 1, 'a PR merged since: the table is stale');
  run(root, '--write');
  assert.match(readFileSync(join(root, 'docs/plans/p.md'), 'utf8'), /\| 1 \| row one \| #7 \| злито \|/);
  assert.equal(run(root, '--ref', 'HEAD~1').code, 1, 'the reference revision decides what counts as merged');
});

test('command: a hand-edited status inside the block is overwritten and fails the check', () => {
  const { root } = repo();
  run(root, '--write');
  const p = join(root, 'docs/plans/p.md');
  writeFileSync(p, readFileSync(p, 'utf8').replace('не злито', 'злито'));
  assert.equal(run(root).code, 1);
});

test('--ref that looks like a git option is refused before git runs (exit 2)', () => {
  const errs = [];
  assert.equal(runCli(['--ref', '--output=x'], { root: '/nonexistent', log: () => {}, err: (m) => errs.push(m) }), 2);
  assert.match(errs.join('\n'), /--ref needs a revision/);
});

// ---- PR mode (--base): only what the PR itself wrote into a table is checked ----
function prRepo() {
  const { root, git } = repo();
  run(root, '--write');
  git('commit', '-q', '-am', 'table generated');
  git('checkout', '-q', '-b', 'pr');
  git('commit', '-q', '--allow-empty', '-m', 'work on the PR');
  git('checkout', '-q', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'row one delivered (#7)'); // another PR merges after the PR's base
  git('checkout', '-q', 'pr');
  git('merge', '-q', '--no-edit', 'main'); // the PR is synced; its table is now one PR behind
  return { root, git, p: join(root, 'docs/plans/p.md') };
}

test('PR mode: another PR merged after the base does not fail a PR that did not touch the table', () => {
  const { root } = prRepo();
  assert.equal(run(root).code, 1, 'strict check (main, daily-main-check) sees the lag');
  const r = run(root, '--ref', 'HEAD', '--base', 'main');
  assert.equal(r.code, 0, r.err.join('\n'));
});

test('PR mode: a status typed by hand into a table the PR edits fails; regenerating passes', () => {
  const { root, git, p } = prRepo();
  writeFileSync(p, readFileSync(p, 'utf8').replace('не злито', 'злито'));
  git('commit', '-q', '-am', 'hand edit');
  const r = run(root, '--ref', 'HEAD', '--base', 'main');
  assert.equal(r.code, 1);
  assert.match(r.err.join('\n'), /typed or changed status-table lines.*node tools\/plan-status\/index\.mjs --write/);
  run(root, '--write');
  git('commit', '-q', '-am', 'regenerated');
  assert.equal(run(root, '--ref', 'HEAD', '--base', 'main').code, 0);
});

test('PR mode: --base needs a revision, is refused with --write', () => {
  assert.equal(runCli(['--base', '--x'], { root: '/nonexistent', log: () => {}, err: () => {} }), 2);
  assert.equal(runCli(['--base', 'main', '--write'], { root: '/nonexistent', log: () => {}, err: () => {} }), 2);
});

test('plan-status-sync.yml: the bot PR body has the description check lines «Напрям» and «Рядок плану» (АН-2, АН-3; #2025)', () => {
  const wf = readFileSync(fileURLToPath(new URL('../../../.github/workflows/plan-status-sync.yml', import.meta.url)), 'utf8');
  const printed = [...wf.matchAll(/^ *printf '%s\\n' (.*)$/gmu)]
    .flatMap((m) => [...m[1].matchAll(/'([^']*)'/gu)].map((x) => x[1]))
    .join('\n');
  assert.equal(readDirection(printed).value, 'Планування');
  assert.deepEqual(planProblems(printed), []);
});

test('plan-status-sync.yml: «Напрям: Планування» matches the files the bot PR changes (АН-2 against files; review #2091)', () => {
  const wf = readFileSync(fileURLToPath(new URL('../../../.github/workflows/plan-status-sync.yml', import.meta.url)), 'utf8');
  assert.match(wf, /^ *git add docs\/plans$/mu);
  const printed = [...wf.matchAll(/^ *printf '%s\\n' (.*)$/gmu)]
    .flatMap((m) => [...m[1].matchAll(/'([^']*)'/gu)].map((x) => x[1]))
    .join('\n');
  assert.deepEqual(directionProblems(printed, [{ filename: 'docs/plans/wave-9.md', additions: 4, deletions: 4 }, { filename: 'docs/plans/releases.md', additions: 1, deletions: 1 }]), []);
});
