// Створено: 2026-12-18
// ПРЛ-17 (release-dev-rules.md): CI sets req-baseline-<ключ>, wave-N and release-<ключ>; an existing tag is never moved.
// Synthetic repositories only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { decideTags, hasOwnerAcceptance, hasWaveReport, TAG_RE } from '../lib/release-tags.mjs';
import { run } from '../release-tags.mjs';

const tagsOf = (input) => decideTags({ existingTags: [], changedFiles: [], read: () => null, readyKeys: [], ...input }).map((t) => t.tag);

test('ПРЛ-17 AC1: the first passing run sets req-baseline-<ключ>; a second run does not set it again', () => {
  assert.deepEqual(tagsOf({ readyKeys: ['dev-rules'] }), ['req-baseline-dev-rules']);
  assert.deepEqual(tagsOf({ readyKeys: ['dev-rules'], existingTags: ['req-baseline-dev-rules'] }), []);
  assert.deepEqual(tagsOf({ readyKeys: ['dev-rules', 'ui-base'], existingTags: ['req-baseline-ui-base'] }), ['req-baseline-dev-rules']);
});

test('ПРЛ-17 AC1: a card that has not passed gets no baseline tag', () => {
  assert.deepEqual(tagsOf({ readyKeys: [] }), []);
});

test('ПРЛ-17 AC2: a merged wave report sets wave-N; no report, no tag; an existing tag stays', () => {
  const files = { 'docs/plans/wave-16.md': '# Хвиля 16\n\n## Звіт хвилі 16\n\nПлан: 9 рядків.\n', 'docs/plans/wave-15.md': '# Хвиля 15\n\n## Зміна обсягу\n' };
  const read = (f) => files[f] ?? null;
  const changedFiles = Object.keys(files);
  assert.deepEqual(tagsOf({ changedFiles, read }), ['wave-16']);
  assert.deepEqual(tagsOf({ changedFiles, read, existingTags: ['wave-16'] }), []);
  assert.deepEqual(tagsOf({ changedFiles: ['docs/plans/wave-16.md'], read: () => '## Звіт хвилі 15\n' }), []);
  assert.deepEqual(tagsOf({ changedFiles: [], read }), []);
  assert.equal(hasWaveReport('### Звіт хвилі 3\n', 3), false);
  assert.equal(hasWaveReport('## Звіт хвилі 3\r\n', 3), true);
  assert.equal(hasWaveReport('## Звіт хвилі 30\n', 3), false);
});

test('ПРЛ-17 AC3: the owner\'s «так» in a merged card sets release-<ключ>; without «так» there is no tag', () => {
  const yes = '# Реліз x\n\nПриймання власником: усі дев\'ять сценаріїв — «так» (#1454, 10.12).\n';
  const no = '# Реліз x\n\nПриймання власником: сценарій 3 — «ні, бо…».\n';
  const none = '# Реліз x\n\nУмова виходу: власник відповів «так» на кожен сценарій приймання.\n';
  const one = (text) => tagsOf({ changedFiles: ['docs/plans/release-x.md'], read: () => text });
  assert.deepEqual(one(yes), ['release-x']);
  assert.deepEqual(one(no), []);
  assert.deepEqual(one(none), []);
  assert.deepEqual(one(null), []);
  assert.deepEqual(tagsOf({ changedFiles: ['docs/plans/release-x.md'], read: () => yes, existingTags: ['release-x'] }), []);
  assert.deepEqual(tagsOf({ changedFiles: [], read: () => yes }), []);
  assert.deepEqual(tagsOf({ changedFiles: ['docs/plans/release-x.md'], read: () => yes + 'зміна\n', readBefore: () => yes }), [], 'the line was already there');
  assert.deepEqual(tagsOf({ changedFiles: ['docs/plans/release-x.md'], read: () => yes, readBefore: () => none }), ['release-x']);
  assert.equal(hasOwnerAcceptance('Приймання власником: сценарії 1–8 — «так», 9 — «ні, бо…».'), false);
});

test('ПРЛ-17: every tag the logic returns matches the allowed shapes; odd keys are dropped', () => {
  const out = tagsOf({ readyKeys: ['ok-1', 'Bad', 'a;b', '1x', 'x_y'], changedFiles: ['docs/plans/wave-1.md', 'docs/plans/release-A.md', 'docs/plans/wave-x.md'], read: () => '## Звіт хвилі 1\nПриймання власником: «так»\n' });
  assert.deepEqual(out, ['req-baseline-ok-1', 'wave-1']);
  assert.ok(out.every((t) => TAG_RE.test(t)));
  assert.equal(TAG_RE.test('wave-1; rm'), false);
  assert.equal(TAG_RE.test('poc-1'), false);
});

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8' }).trim();
const CARD = ['# Реліз x', '', '## Перед стартом', '', '| № | Пункт | Стан | Доказ |', '|---|---|---|---|', ...[1, 2, 3, 4, 5, 6].map((n) => `| ${n} | п${n} | не стосується — немає | |`), ''].join('\n');

test('ПРЛ-17 AC1: run() on a repository — a tag that already stands on an older commit is not offered again', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-'));
  fs.mkdirSync(path.join(root, 'docs/plans'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/requirements'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/requirements/.keep'), '');
  git(root, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'docs/plans/release-x.md'), CARD);
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'one');
  const first = git(root, 'rev-parse', 'HEAD');
  const tags = (sha, before) => run({ root, sha, before }).map((t) => t.tag);
  assert.deepEqual(tags(first), ['req-baseline-x']);
  git(root, 'tag', 'req-baseline-x', first);
  fs.writeFileSync(path.join(root, 'docs/plans/wave-1.md'), '## Звіт хвилі 1\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'two');
  const second = git(root, 'rev-parse', 'HEAD');
  assert.deepEqual(tags(second, first), ['wave-1']);
  assert.deepEqual(tags(second, '0'.repeat(40)), ['wave-1']);
  assert.throws(() => run({ root, sha: 'HEAD; id' }), /40-hex/);
  fs.rmSync(root, { recursive: true });
});
