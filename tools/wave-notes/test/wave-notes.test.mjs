// Створено: 2026-12-03
// Wave and release tag notes (owner decisions 2026-12-03; tag scheme: wave-N and release-<key>): synthetic PR titles and a throwaway local git repository; no network.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { groupByRequirement, notesFromGit, OTHER, parseSubject, parseTag, previousTag, renderNotes, requirementIdOf } from '../lib.mjs';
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

test('parseTag: two families — wave-N and release-<key>; nothing else is a tag of these notes', () => {
  assert.deepEqual(parseTag('wave-2'), { family: 'wave', n: 2 });
  assert.deepEqual(parseTag('wave-10'), { family: 'wave', n: 10 });
  assert.deepEqual(parseTag('release-poc'), { family: 'release', key: 'poc' });
  assert.deepEqual(parseTag('release-capital-1'), { family: 'release', key: 'capital-1' });
  assert.deepEqual(parseTag('release-web-mobile'), { family: 'release', key: 'web-mobile' });
  for (const bad of ['poc-0.2', 'poc-1.0', 'wave-0', 'wave-02', 'wave-x', 'wave-1000', 'release-', 'release-Poc', 'release-poc-', 'release--poc', 'release-poc; rm -rf', 'v1', 'wave-2 ']) {
    assert.equal(parseTag(bad), null, bad);
  }
});

test('previousTag: wave-N — the wave tag just below by N, not by name order; null for the first', () => {
  const tags = ['wave-10', 'wave-2', 'wave-9', 'wave-3', 'release-poc', 'poc-0.2', 'v1'];
  assert.equal(previousTag('wave-10', tags), 'wave-9');
  assert.equal(previousTag('wave-3', tags), 'wave-2');
  assert.equal(previousTag('wave-2', tags), null, 'a release-* tag is another family');
  assert.throws(() => previousTag('wave-latest', tags), /not a wave or release tag/);
  assert.throws(() => previousTag('poc-0.2', tags), /not a wave or release tag/);
});

test('previousTag: release-<key> — the nearest earlier key in the plan order that has a tag; null for the first', () => {
  const plan = ['poc', 'accounts', 'import', 'ds', 'billing', 'vault'];
  const tags = ['release-poc', 'release-import', 'release-billing', 'release-vault', 'wave-7', 'release-dropped'];
  assert.equal(previousTag('release-vault', tags, plan), 'release-billing');
  assert.equal(previousTag('release-billing', tags, plan), 'release-import', 'skips a release with no tag (ds)');
  assert.equal(previousTag('release-import', tags, plan), 'release-poc', 'by plan order, not by the alphabet');
  assert.equal(previousTag('release-poc', tags, plan), null, 'a wave-* tag is another family');
  assert.throws(() => previousTag('release-dropped', tags, plan), /release key «dropped» is not in docs\/plans\/releases\.md/);
  assert.throws(() => previousTag('release-poc', tags), /needs the release order/);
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
    tag: 'wave-3',
    previous: 'wave-2',
    prs: [
      { number: 2, title: 'FIN-03: <script>alert(1)</script> `x`' },
      { number: 1, title: 'After-compact hook' },
    ],
  });
  assert.equal(
    notes,
    [
      'PR, злиті з wave-2 до wave-3: 2.',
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
  assert.match(renderNotes({ tag: 'wave-2', previous: null, prs: [] }), /до wave-2 \(перший тег хвилі\): 0\.\n\nЖодного PR\.\n$/);
  assert.match(renderNotes({ tag: 'release-poc', previous: null, prs: [] }), /^PR, злиті до release-poc \(перший тег релізу\): 0\./);
  assert.match(renderNotes({ tag: 'release-accounts', previous: 'release-poc', prs: [] }), /^PR, злиті з release-poc до release-accounts: 0\./);
});

test('notesFromGit: only merged PRs from the subjects, the previous tag from the list', () => {
  const { previous, notes } = notesFromGit({
    tag: 'wave-3',
    tags: ['wave-2', 'wave-3', 'release-poc'],
    subjects: ['BUD-03: widget (#7)', 'a direct commit'],
  });
  assert.equal(previous, 'wave-2');
  assert.match(notes, /: 1\.\n\n### BUD-03\n\n- BUD-03: widget \(#7\)\n$/);
});

const PLAN = (keys) =>
  `# Релізи\n\n| № | Ключ | Реліз | Що входить | Пунктів (орієнтир) | SP | Хвиль (P50 / P80) |\n| --- | --- | --- | --- | --- | --- | --- |\n${keys
    .map((k, i) => `| ${i + 1} | ${k} | ${k} | — | 1 | 1 | 1 |`)
    .join('\n')}\n| — | — | До розбору | пункт без релізу | — | — | — |\n`;

test('waveNotes: on a local repository, each family from its own previous tag; release order from docs/plans/releases.md', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-notes-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'test');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'tag.gpgsign', 'false');
    const commit = (subject) => git('commit', '-q', '--allow-empty', '-m', subject);
    fs.mkdirSync(path.join(dir, 'docs/plans'), { recursive: true });
    // Alphabetical order would put «accounts» before «poc»: the plan order must win.
    fs.writeFileSync(path.join(dir, 'docs/plans/releases.md'), PLAN(['poc', 'accounts', 'import']));
    git('add', '.');
    commit('PRC-01: before the first wave (#1)');
    git('tag', 'wave-2');
    commit('FIN-03: list (#2)');
    commit('Fix two flaky tests (#3)');
    commit('FIN-01: accounts (#4)');
    git('tag', 'wave-3');
    git('tag', 'release-poc');
    commit('BUD-03: budget (#5)');
    git('tag', 'wave-4');
    commit('ACC-01: accounts release (#6)');
    git('tag', 'wave-5');
    git('tag', 'release-accounts');
    commit('IMP-01: after the tags (#7)');

    const first = waveNotes('wave-2', dir);
    assert.equal(first.previous, null);
    assert.match(first.notes, /перший тег хвилі/);
    assert.match(first.notes, /### PRC-01\n\n- PRC-01: before the first wave \(#1\)/);

    const w3 = waveNotes('wave-3', dir);
    assert.equal(w3.previous, 'wave-2');
    assert.match(w3.notes, /^PR, злиті з wave-2 до wave-3: 3\./);
    assert.match(w3.notes, /### FIN-01\n\n- FIN-01: accounts \(#4\)\n\n### FIN-03\n\n- FIN-03: list \(#2\)\n\n### Інше\n\n- Fix two flaky tests \(#3\)\n$/);
    assert.doesNotMatch(w3.notes, /#1\)|#5\)/);

    assert.equal(waveNotes('wave-5', dir).previous, 'wave-4');

    const poc = waveNotes('release-poc', dir);
    assert.equal(poc.previous, null, 'the first release: from the start of history, wave tags do not count');
    assert.match(poc.notes, /^PR, злиті до release-poc \(перший тег релізу\): 4\./);

    const acc = waveNotes('release-accounts', dir);
    assert.equal(acc.previous, 'release-poc', 'not wave-4, the nearest tag of another family');
    assert.match(acc.notes, /^PR, злиті з release-poc до release-accounts: 2\./);
    assert.match(acc.notes, /### ACC-01\n\n- ACC-01: accounts release \(#6\)\n\n### BUD-03\n\n- BUD-03: budget \(#5\)\n$/);

    assert.throws(() => waveNotes('wave-9', dir), /does not exist/);
    assert.throws(() => waveNotes('poc-0.2', dir), /not a wave or release tag/);
    git('tag', 'release-vault');
    assert.throws(() => waveNotes('release-vault', dir), /release key «vault» is not in docs\/plans\/releases\.md/);
    // The plan is read as it is at the tag, not from the working tree.
    fs.writeFileSync(path.join(dir, 'docs/plans/releases.md'), '# Релізи\n\nТаблиці немає.\n');
    assert.equal(waveNotes('release-accounts', dir).previous, 'release-poc');
    git('add', '.');
    commit('Break the plan (#8)');
    git('tag', 'release-import');
    assert.throws(() => waveNotes('release-import', dir), /docs\/plans\/releases\.md at release-import: no release table/);
    assert.equal(waveNotes('wave-3', dir).previous, 'wave-2', 'a wave tag does not read the plan');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renderNotes: a title cannot mention a user', () => {
  const notes = renderNotes({ tag: 'wave-3', previous: null, prs: [{ number: 5, title: 'Thanks @someone' }] });
  assert.ok(!notes.includes('@s'));
  assert.ok(notes.includes('@\u200bsomeone'));
});
