// Створено: 2026-12-18
// АН-2 і АН-3 (docs/plans/release-dev-analytics.md, рядок A2): the «Напрям:» line against the files, the plan line,
// «PR-продовження», SP for the group «Продукт», `size-exception` with the owner's quote; Q-080 «а»: PRs created before the start day are not touched.
// Run: node --test tools/pr-rules
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { checkDescription } from '../lib/description.mjs';
import { continuationProblems, DIRECTION_RULES_START, lineProblems, readContinuation, readDirection, rulesApply } from '../lib/direction-line.mjs';
import { changedFilesLocal, parseNumstat } from '../lib/local.mjs';
import { labelTrust } from '../lib/merge-ready.mjs';
import { readSpState } from '../lib/sp-line.mjs';

const NEW = '2026-12-19T10:00:00Z';
const OLD = '2026-12-18T20:00:00Z';
const file = (filename, additions, deletions = 0) => ({ filename, additions, deletions });
const PROCESS = [file('tools/pr-rules/lib/x.mjs', 90), file('docs/plans/wave-13.md', 10)];
const body = (...lines) => lines.join('\n');
const OK = body('Напрям: Перевірки процесу й CI', 'Рядок плану: wave-13.md №5');

describe('АН-2: the «Напрям:» line', () => {
  it('a match passes: the line equals the direction of ≥ 60 % of the counted lines', () => {
    assert.deepEqual(lineProblems(OK, { files: PROCESS, createdAt: NEW }), []);
    assert.equal(readDirection('- **Напрям:** Планування').value, 'Планування');
  });
  it('a mismatch is an error naming the direction the files give', () => {
    const p = lineProblems(body('Напрям: Планування', 'Рядок плану: поза планом'), { files: PROCESS, createdAt: NEW });
    assert.equal(p.length, 1);
    assert.match(p[0], /does not match the files: 90 %.*«Перевірки процесу й CI»/);
  });
  it('no line, two lines, a made-up or session-only name are errors', () => {
    assert.match(lineProblems('Рядок плану: поза планом', { files: PROCESS, createdAt: NEW }).join(), /no «Напрям: /);
    assert.match(readDirection('Напрям: Планування\nНапрям: Дашборд розробки').problem, /2 «Напрям» lines/);
    for (const v of ['Щось інше', 'Координація без PR', '`Планування`', '']) assert.match(readDirection(`Напрям: ${v}`).problem ?? '', /is not/, v);
  });
  it('a mixed PR has no direction by files: the author line decides (rule 6)', () => {
    const mixed = [file('tools/pr-rules/lib/x.mjs', 50), file('docs/plans/wave-13.md', 50)];
    assert.deepEqual(lineProblems(body('Напрям: Планування', 'Поза планом'), { files: mixed, createdAt: NEW }), []);
  });
  it('a test-only PR is not compared (tests are not counted)', () => {
    assert.deepEqual(lineProblems(OK, { files: [file('apps/web/e2e/a.spec.ts', 400)], createdAt: NEW }), []);
  });
  it('a truncated file list prints a notice when the comparison is skipped', () => {
    const seen = [];
    lineProblems(body('Напрям: Планування', 'Поза планом'), { files: PROCESS, truncated: true, createdAt: NEW, notice: (m) => seen.push(m) });
    assert.equal(seen.length, 1);
    assert.match(seen[0], /truncated/);
    lineProblems(body('Напрям: Планування', 'Поза планом'), { files: PROCESS, createdAt: NEW, notice: (m) => seen.push(m) });
    assert.equal(seen.length, 1);
  });
  it('a truncated file list skips the comparison, not the line', () => {
    assert.deepEqual(lineProblems(body('Напрям: Планування', 'Поза планом'), { files: PROCESS, truncated: true, createdAt: NEW }), []);
  });
  it('a folder without a direction is an error', () => {
    const p = lineProblems(OK, { files: [...PROCESS, file('tools/brand-new/a.mjs', 1)], createdAt: NEW });
    assert.match(p.join(), /no direction has: tools\/brand-new/);
  });
  it('the line in a comment or code fence does not count', () => {
    assert.match(readDirection('<!-- Напрям: Планування -->').problem, /no «Напрям/);
    assert.match(readDirection('```\nНапрям: Планування\n```').problem, /no «Напрям/);
  });
  it('«PR-продовження»: optional; the named PRs must exist; a malformed line is an error', async () => {
    assert.deepEqual(readContinuation(OK), { numbers: [], problem: null });
    assert.deepEqual(readContinuation('PR-продовження: #12, #15').numbers, [12, 15]);
    assert.match(readContinuation('PR-продовження: 12').problem, /is not «PR-продовження: #N»/);
    assert.match(lineProblems(`${OK}\nPR-продовження: dvanadtsyat`, { files: PROCESS, createdAt: NEW }).join(), /PR-продовження/);
    const exists = async (n) => n === 12;
    assert.deepEqual(await continuationProblems('PR-продовження: #12', exists, { self: 99, createdAt: NEW }), []);
    assert.deepEqual(await continuationProblems('PR-продовження: #12, #13', exists, { self: 99, createdAt: NEW }), ['«PR-продовження: #13»: no such PR.']);
    assert.match((await continuationProblems('PR-продовження: #99', exists, { self: 99, createdAt: NEW }))[0], /itself/);
    assert.deepEqual(await continuationProblems('PR-продовження: #13', exists, { self: 99, createdAt: OLD }), []);
  });
  it('a PR opened before the start day, or with no date, is not touched (Q-080 «а»)', () => {
    assert.equal(DIRECTION_RULES_START, '2026-12-19T00:00:00Z');
    assert.equal(rulesApply(OLD), false);
    assert.equal(rulesApply(undefined), false);
    assert.equal(rulesApply(NEW), true);
    assert.deepEqual(lineProblems('', { files: [file('tools/brand-new/a.mjs', 1)], createdAt: OLD }), []);
    assert.deepEqual(lineProblems('', { files: PROCESS }), []);
  });
  it('checkDescription runs the check; local line counts come from git numstat', () => {
    const base = { title: 'CICD-01: x', ids: new Set(['CICD-01']), files: PROCESS, createdAt: NEW };
    const full = (extra) => body('## Requirement', 'r', '## Acceptance criteria covered', 'a', '## Size estimate (SP)', 'SP: 2 (P10 100 · P50 200 · P90 400 рядків)', 'Вид роботи: накладні', '## How it was tested', '- [x] t', '## Sensitive areas touched', '- [x] x', extra);
    assert.deepEqual(checkDescription({ ...base, body: full(OK) }).filter((p) => /Напрям|plan line/.test(p)), []);
    assert.equal(checkDescription({ ...base, body: full('') }).filter((p) => /Напрям|plan line/.test(p)).length, 2);
    assert.deepEqual([...parseNumstat('3\t1\ta.mjs\0-\t-\tb.png\0')], [['a.mjs', { additions: 3, deletions: 1 }], ['b.png', { additions: 0, deletions: 0 }]]);
  });
  it('local: changedFilesLocal fills additions and deletions from git', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an02-'));
    const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
    git('add', '.');
    git('commit', '-qm', 'a');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'two\nthree\n');
    git('commit', '-qam', 'b');
    const [f] = changedFilesLocal(dir, 'HEAD~1');
    assert.deepEqual([f.filename, f.additions, f.deletions], ['a.txt', 2, 1]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('АН-3: the plan line, SP, size-exception', () => {
  it('«Рядок плану: wave-N.md …» and «поза планом» pass; neither is an error', () => {
    for (const l of ['Рядок плану: wave-13.md №5', '- Рядок плану: docs/plans/wave-14.md №3', 'Рядок плану: поза планом', 'Рядок плану: Поза планом (процес)', 'Поза планом']) {
      assert.deepEqual(lineProblems(body('Напрям: Планування', l), { files: [file('docs/plans/a.md', 5)], createdAt: NEW }), [], l);
    }
    for (const l of ['', 'Рядок плану: тижня', 'Рядок плану: wave-13', '`Рядок плану: wave-13.md`', '<!-- Рядок плану: wave-13.md -->']) {
      assert.match(lineProblems(body('Напрям: Планування', l), { files: [file('docs/plans/a.md', 5)], createdAt: NEW }).join(), /no plan line/, l);
    }
  });
  it('SP is required of a «Продукт» PR (and of every PR): no line, no pass', () => {
    assert.equal(readSpState('Напрям: Сервер і дані').state, 'missing');
    assert.equal(readSpState('SP: 3 (P10 200 · P50 300 · P90 600 рядків)').state, 'ok');
    const p = checkDescription({ title: 'BUD-03: x', body: 'Напрям: Сервер і дані', ids: new Set(['BUD-03']), files: [file('apps/api/src/a.ts', 9)], createdAt: NEW });
    assert.ok(p.some((x) => /Every PR is estimated/.test(x)));
  });
  it('size-exception counts only from the owner: by hand, or via the lead with the quote «size-exception» in the body', () => {
    const ex = { owner: 'owner', actor: 'owner', viaApp: true };
    assert.equal(labelTrust('size-exception', { ...ex, body: 'Рішення власника (2026-12-18): «так, size-exception»' }).ok, true);
    assert.equal(labelTrust('size-exception', { ...ex, body: 'Рішення власника (2026-12-18): так' }).ok, false);
    assert.equal(labelTrust('size-exception', { ...ex, body: '' }).ok, false);
    assert.equal(labelTrust('size-exception', { ...ex, viaApp: false, body: '' }).ok, true);
    assert.equal(labelTrust('size-exception', { ...ex, actor: 'someone', body: 'Рішення власника (2026-12-18): size-exception' }).ok, false);
  });
  it('the PR template names the new lines', () => {
    const t = fs.readFileSync(new URL('../../../.github/pull_request_template.md', import.meta.url), 'utf8');
    for (const s of ['Напрям:', 'Рядок плану:', 'поза планом', 'PR-продовження:']) assert.ok(t.includes(s), s);
  });
});
