// Створено: 2026-12-03
// Wave tag notes (owner decision 2026-12-03): synthetic PR titles and a throwaway local git repository; no network.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { groupByRequirement, notesFromGit, OTHER, parseSubject, previousTag, renderNotes, requirementIdOf } from '../lib.mjs';
import { waveNotes } from '../index.mjs';

test('requirementIdOf: the ID at the start of a title, the first of several, null without one', () => {
  assert.equal(requirementIdOf('FIN-03: transaction list'), 'FIN-03');
  assert.equal(requirementIdOf('FLW-10, UX-09: import wizard'), 'FLW-10');
  assert.equal(requirementIdOf('FIN-03 / FIN-12: card'), 'FIN-03');
  assert.equal(requirementIdOf('BUD-14 FR 7: rollover'), 'BUD-14');
  assert.equal(requirementIdOf('AST-14a: vault item'), 'AST-14a');
  assert.equal(requirementIdOf('GRID-00: grid rules'), 'GRID-00');
  assert.equal(requirementIdOf('Fix two flaky tests'), null);
  assert.equal(requirementIdOf('test(api): retry'), null);
  assert.equal(requirementIdOf('See FIN-03 later'), null, 'only at the start');
});

test('parseSubject: a squash merge `<title> (#N)`; other commits are not PRs', () => {
  assert.deepEqual(parseSubject('FIN-03: list (#812)'), { number: 812, title: 'FIN-03: list' });
  assert.deepEqual(parseSubject('Fix (#1) in title (#20)'), { number: 20, title: 'Fix (#1) in title' });
  assert.equal(parseSubject('Merge branch main'), null);
  assert.equal(parseSubject('FIN-03: list #812'), null);
});

test('previousTag: the wave tag just below by version, not by name order; null for the first', () => {
  const tags = ['poc-0.10', 'poc-0.2', 'poc-0.9', 'poc-1.0', 'v1', 'poc-x'];
  assert.equal(previousTag('poc-0.10', tags), 'poc-0.9');
  assert.equal(previousTag('poc-1.0', tags), 'poc-0.10');
  assert.equal(previousTag('poc-0.2', tags), null);
  assert.throws(() => previousTag('poc-latest', tags), /not a wave tag/);
  assert.throws(() => previousTag('poc-0.2; rm -rf', tags), /not a wave tag/);
});

test('groupByRequirement: by ID in natural order, «Інше» last, each PR once, by number inside a group', () => {
  const groups = groupByRequirement([
    { number: 30, title: 'Fix two flaky tests' },
    { number: 12, title: 'FIN-03: second' },
    { number: 11, title: 'FIN-03: first' },
    { number: 14, title: 'AST-14a: suffix' },
    { number: 13, title: 'AST-02: two' },
    { number: 15, title: 'AST-14: fourteen' },
    { number: 17, title: 'AST-102: three digits' },
    { number: 16, title: 'BUD-05, FIN-03: shared' },
  ]);
  assert.deepEqual(
    groups.map(([k, list]) => [k, list.map((p) => p.number)]),
    [
      ['AST-02', [13]],
      ['AST-14', [15]],
      ['AST-14a', [14]],
      ['AST-102', [17]],
      ['BUD-05', [16]],
      ['FIN-03', [11, 12]],
      [OTHER, [30]],
    ],
  );
  assert.equal(OTHER, 'Інше');
});

test('renderNotes: a count line, one section per ID, titles kept as text', () => {
  const notes = renderNotes({
    tag: 'poc-0.3',
    previous: 'poc-0.2',
    prs: [
      { number: 2, title: 'FIN-03: <script>alert(1)</script> `x`' },
      { number: 1, title: 'After-compact hook' },
    ],
  });
  assert.equal(
    notes,
    [
      'PR, злиті з poc-0.2 до poc-0.3: 2.',
      '',
      '### FIN-03',
      '',
      '- FIN-03: \\<script\\>alert(1)\\</script\\> \\`x\\` (#2)',
      '',
      '### Інше',
      '',
      '- After-compact hook (#1)',
      '',
    ].join('\n'),
  );
  assert.match(renderNotes({ tag: 'poc-0.2', previous: null, prs: [] }), /до poc-0\.2 \(перший тег хвилі\): 0\.\n\nЖодного PR\.\n$/);
});

test('notesFromGit: only merged PRs from the subjects, the previous tag from the list', () => {
  const { previous, notes } = notesFromGit({
    tag: 'poc-0.3',
    tags: ['poc-0.2', 'poc-0.3'],
    subjects: ['BUD-03: widget (#7)', 'a direct commit'],
  });
  assert.equal(previous, 'poc-0.2');
  assert.match(notes, /: 1\.\n\n### BUD-03\n\n- BUD-03: widget \(#7\)\n$/);
});

test('waveNotes: on a local repository, only the PRs between the previous wave tag and this one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-notes-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'test');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'tag.gpgsign', 'false');
    const commit = (subject) => git('commit', '-q', '--allow-empty', '-m', subject);
    commit('PRC-01: before the first wave (#1)');
    git('tag', 'poc-0.1');
    commit('FIN-03: list (#2)');
    commit('Fix two flaky tests (#3)');
    commit('FIN-01: accounts (#4)');
    git('tag', 'poc-0.2');
    commit('BUD-03: after the tag (#5)');

    const first = waveNotes('poc-0.1', dir);
    assert.equal(first.previous, null);
    assert.match(first.notes, /### PRC-01\n\n- PRC-01: before the first wave \(#1\)/);

    const { previous, notes } = waveNotes('poc-0.2', dir);
    assert.equal(previous, 'poc-0.1');
    assert.match(notes, /^PR, злиті з poc-0\.1 до poc-0\.2: 3\./);
    assert.match(notes, /### FIN-01\n\n- FIN-01: accounts \(#4\)\n\n### FIN-03\n\n- FIN-03: list \(#2\)\n\n### Інше\n\n- Fix two flaky tests \(#3\)\n$/);
    assert.doesNotMatch(notes, /#1\)|#5\)/);
    assert.throws(() => waveNotes('poc-0.9', dir), /does not exist/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renderNotes: a title cannot mention a user', () => {
  const notes = renderNotes({ tag: 'poc-0.3', previous: null, prs: [{ number: 5, title: 'Thanks @someone' }] });
  assert.ok(!notes.includes('@s'));
  assert.ok(notes.includes('@\u200bsomeone'));
});
