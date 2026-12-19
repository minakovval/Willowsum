// ===== FILE: tools/req-check/test/release-tags-guards.test.mjs =====
// Створено: 2026-12-18
// ПРЛ-17 (release-dev-rules.md): the guards of the CI tag decision and of .github/workflows/ci-tags.yml — no tag on a
// failed check, no tag from a look-alike line or file, tag names only of the allowed shapes, an existing tag never moved.
// Synthetic repositories only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { decideTags, TAG_RE } from '../lib/release-tags.mjs';
import { run } from '../release-tags.mjs';

const tagsOf = (input) => decideTags({ existingTags: [], changedFiles: [], read: () => null, readyKeys: [], ...input }).map((t) => t.tag);
const YES = 'Приймання власником: усі сценарії — «так» (#1, 10.12).\n';

test('ПРЛ-17 AC1: run() sets no req-baseline for a card whose «Перед стартом» has not passed or cannot be read', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rtg-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: root, encoding: 'utf8' }).trim();
  const card = (first) =>
    ['# Реліз x', '', '## Перед стартом', '', '| № | Пункт | Стан | Доказ |', '|---|---|---|---|', `| 1 | п1 | ${first} | |`, ...[2, 3, 4, 5, 6].map((n) => `| ${n} | п${n} | не стосується — немає | |`), ''].join('\n');
  try {
    fs.mkdirSync(path.join(root, 'docs/plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'docs/requirements'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs/requirements/.keep'), '');
    fs.writeFileSync(path.join(root, 'docs/plans/release-x.md'), card('ні'));
    fs.writeFileSync(path.join(root, 'docs/plans/release-y.md'), card('не стосується — немає'));
    fs.mkdirSync(path.join(root, 'docs/plans/release-z.md')); // the check throws on it: fail closed
    fs.writeFileSync(path.join(root, 'docs/plans/release-z.md/card.md'), card('не стосується — немає'));
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'one');
    assert.deepEqual(
      run({ root, sha: git('rev-parse', 'HEAD') }).map((t) => t.tag),
      ['req-baseline-y'],
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ПРЛ-17 AC3: the exit-condition line «- Приймання власником: «так» на всіх сценаріях» of a new card sets no release tag', () => {
  const card = '# Реліз x\n\n## Умови виходу\n\n- Приймання власником: «так» на всіх сценаріях цієї картки.\n';
  assert.deepEqual(tagsOf({ changedFiles: ['docs/plans/release-x.md'], read: () => card }), []);
  assert.deepEqual(tagsOf({ changedFiles: ['docs/plans/release-x.md'], read: () => `> ${YES}` }), []);
});

test('ПРЛ-17: a card or wave file of an odd name or outside docs/plans sets no tag', () => {
  const read = () => `${YES}## Звіт хвилі 3\n`;
  for (const f of ['docs/plans/release-1x.md', 'docs/plans/release-x-.md', 'docs/plans/release--.md', 'docs/plans/release-a--b.md'])
    assert.deepEqual(tagsOf({ changedFiles: [f], read }), [], f);
  for (const f of ['docs/other/wave-3.md', 'docs/plans/old/wave-3.md', 'docs/plans/release-x.md.bak', 'docs/plans/wave-3.md.orig'])
    assert.deepEqual(tagsOf({ changedFiles: [f], read }), [], f);
});

test('ПРЛ-17: TAG_RE accepts only req-baseline-<key>, release-<key> and wave-<n>', () => {
  for (const ok of ['req-baseline-dev-rules', 'release-poc', 'wave-16']) assert.equal(TAG_RE.test(ok), true, ok);
  for (const bad of ['release-a;b', 'release-A', 'release-x y', 'req-baseline-x/y', 'release-$(id)', 'wave-1\n', 'refs/tags/wave-1', 'wave-1a', 'release-', 'v1.0'])
    assert.equal(TAG_RE.test(bad), false, JSON.stringify(bad));
});

test('ПРЛ-17: ci-tags.yml — push to main only, write token only in `create` without checkout, POST only, names checked before the API call', () => {
  const wf = fs.readFileSync(new URL('../../../.github/workflows/ci-tags.yml', import.meta.url), 'utf8');
  const lines = wf.split('\n').filter((l) => !/^\s*#/.test(l));
  const body = lines.join('\n');
  assert.match(body, /^on:\n {2}push:\n {4}branches: \[main\]\n\n/m, 'push to main only');
  assert.doesNotMatch(body, /pull_request|workflow_dispatch|workflow_run|schedule/);
  assert.match(body, /^permissions: \{\}$/m);
  const create = body.slice(body.indexOf('\n  create:'));
  const decide = body.slice(body.indexOf('\n  decide:'), body.indexOf('\n  create:'));
  assert.equal((body.match(/contents: write/g) ?? []).length, 1);
  assert.match(create, /contents: write/);
  assert.doesNotMatch(decide, /write/);
  assert.doesNotMatch(create, /uses:/, 'the write job runs no action and no repository code');
  assert.doesNotMatch(create, /-X (PATCH|PUT|DELETE)|--method (PATCH|PUT|DELETE)|force/i, 'an existing tag is never moved or deleted');
  assert.match(create, /gh api -X POST "repos\/\$GITHUB_REPOSITORY\/git\/refs"/);
  const check = create.indexOf("grep -Eq '^((req-baseline|release)-[a-z0-9-]+|wave-[0-9]+)$'");
  assert.ok(check > 0 && check < create.indexOf('gh api'), 'the tag name is checked before the API call');
  assert.match(decide, /grep -E '\^\(\(req-baseline\|release\)-\[a-z0-9-\]\+\|wave-\[0-9\]\+\)\$'/);
  let runIndent = -1;
  let scripts = 0;
  for (const l of wf.split('\n')) {
    const indent = l.search(/\S/);
    if (runIndent >= 0 && (indent < 0 || indent > runIndent)) {
      assert.doesNotMatch(l, /\$\{\{/, `no expression inside a run: script: ${l.trim()}`);
      continue;
    }
    runIndent = /^\s*(?:- )?run: \|/.test(l) ? l.indexOf('run:') : -1;
    if (runIndent >= 0) scripts += 1;
  }
  assert.equal(scripts, 2, 'both run: scripts were checked');
  for (const u of body.match(/uses: \S+/g) ?? []) assert.match(u, /@[0-9a-f]{40}$/, u);
});
