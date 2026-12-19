// Створено: 2026-12-19
// ПРЛ-18 (release-dev-rules.md): `--changed-since <tag>` and the share of changed items. A temporary git repository
// with a tag `req-baseline-<key>`; the real repository gets no tag and no write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const CLI = new URL('../index.mjs', import.meta.url).pathname;
const view = (ac2) => `# ABC-01 — Приклад\n\n> Згенеровано з [ABC-01.md](ABC-01.md)\n\n**Функціональні вимоги**\n\n1. Система показує список.\n\n**Критерії приймання**\n\n1. **Given** а **When** б **Then** в (FR 1)\n2. ${ac2}\n\n**Граничні випадки**\n\n- Порожній список (FR 1)\n`;
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'pipe', encoding: 'utf8' });

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prl18-'));
  fs.mkdirSync(path.join(dir, 'docs/requirements/abc'), { recursive: true });
  const file = path.join(dir, 'docs/requirements/abc/ABC-01.alpha.md');
  fs.writeFileSync(file, view('**Given** г **When** д **Then** е (FR 1)'));
  git(dir, 'init', '-q');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'tag', 'req-baseline-alpha');
  return { dir, file };
}
const run = (dir, ...a) => spawnSync(process.execPath, [CLI, '--root', dir, ...a], { encoding: 'utf8' });
const commit = (dir) => { git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'edit'); };

test('ПРЛ-18 AC 1: a changed AC after the tag is named in the output and counted «1 з N» in the JSON', () => {
  const { dir, file } = repo();
  fs.writeFileSync(file, view('**Given** г **When** д **Then** інше (FR 1)'));
  commit(dir);
  const json = path.join(dir, 'out/changed.json');
  const r = run(dir, '--changed-since', 'req-baseline-alpha', '--release', 'alpha', '--changed-json', json);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ABC-01\.alpha AC 2/);
  assert.doesNotMatch(r.stdout, /ABC-01\.alpha (AC 1|FR 1|EC 1)/);
  assert.match(r.stdout, /1 змінених з 4/);
  const j = JSON.parse(fs.readFileSync(json, 'utf8'));
  assert.deepEqual([j.changed, j.total, j.pct], [1, 4, 25]);
  assert.deepEqual(j.items, ['ABC-01.alpha AC 2']);
});

test('ПРЛ-18 AC 1: an item added after the tag counts as changed', () => {
  const { dir, file } = repo();
  fs.writeFileSync(file, `${view('**Given** г **When** д **Then** е (FR 1)')}- Новий випадок (FR 1)\n`);
  commit(dir);
  const r = run(dir, '--changed-since', 'req-baseline-alpha', '--release', 'alpha');
  assert.match(r.stdout, /ABC-01\.alpha EC 2/);
  assert.match(r.stdout, /1 змінених з 5/);
});

test('ПРЛ-18 AC 2: no change after the tag prints «0 змінених» and a 0 % share', () => {
  const { dir } = repo();
  const json = path.join(dir, 'changed.json');
  const r = run(dir, '--changed-since', 'req-baseline-alpha', '--release', 'alpha', '--changed-json', json);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /0 змінених/);
  const j = JSON.parse(fs.readFileSync(json, 'utf8'));
  assert.deepEqual([j.changed, j.total, j.pct, j.items], [0, 4, 0, []]);
});

test('ПРЛ-18: a release with other views is not counted', () => {
  const { dir } = repo();
  const r = run(dir, '--changed-since', 'req-baseline-alpha', '--release', 'beta');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no release views/);
});

test('ПРЛ-18: an unknown or malformed tag is an error with a message and a non-zero exit, never «0 змінених»', () => {
  const { dir } = repo();
  for (const tag of ['req-baseline-nope', '--output=x', 'a..b', 'x y']) {
    const r = run(dir, '--changed-since', tag, '--release', 'alpha');
    assert.notEqual(r.status, 0, tag);
    assert.doesNotMatch(r.stdout, /змінених/);
    assert.match(r.stderr, /--changed-since/);
  }
  assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('ПРЛ-18: --key is the same as --release for --changed-since', () => {
  const { dir } = repo();
  const r = run(dir, '--changed-since', 'req-baseline-alpha', '--key', 'alpha');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /0 змінених з 4/);
});

test('ПРЛ-18 AC 1: a view that did not exist at the tag counts all its items as changed', () => {
  const { dir } = repo();
  fs.writeFileSync(path.join(dir, 'docs/requirements/abc/ABC-02.alpha.md'), view('**Given** г **When** д **Then** е (FR 1)'));
  commit(dir);
  const r = run(dir, '--changed-since', 'req-baseline-alpha', '--key', 'alpha');
  assert.match(r.stdout, /4 змінених з 8/);
});
