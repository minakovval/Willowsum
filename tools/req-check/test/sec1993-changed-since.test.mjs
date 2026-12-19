// Створено: 2026-12-19
// Security review of #1993 (ПРЛ-18): the tag of `--changed-since` is a tag only, validated before git sees it, and
// a branch, a revision expression or an option is refused with a non-zero exit. Temporary git repository only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const CLI = new URL('../index.mjs', import.meta.url).pathname;
const view = `# ABC-01 — Приклад\n\n> Згенеровано з [ABC-01.md](ABC-01.md)\n\n**Функціональні вимоги**\n\n1. Система показує список.\n\n**Критерії приймання**\n\n1. **Given** а **When** б **Then** в (FR 1)\n`;
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'pipe', encoding: 'utf8' });
const run = (dir, ...a) => spawnSync(process.execPath, [CLI, '--root', dir, ...a], { encoding: 'utf8' });

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec1993-'));
  fs.mkdirSync(path.join(dir, 'docs/requirements/abc'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs/requirements/abc/ABC-01.alpha.md'), view);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'tag', 'req-baseline-alpha');
  git(dir, 'branch', 'feature');
  return dir;
}

test('sec #1993: a branch name or a full ref that is not a tag is refused, never read as the baseline', () => {
  const dir = repo();
  for (const name of ['main', 'feature', 'refs/heads/main']) {
    const r = run(dir, '--changed-since', name, '--release', 'alpha');
    assert.notEqual(r.status, 0, name);
    assert.doesNotMatch(r.stdout, /змінених/, name);
    assert.match(r.stderr, /not found/, name);
  }
});

test('sec #1993: an option, a revision expression or a path form is refused by the name check before git runs', () => {
  const dir = repo();
  for (const name of ['-x', '--output=out.txt', 'req-baseline-alpha^{tree}', 'req-baseline-alpha~1', 'req-baseline-alpha:docs', '@', 'HEAD@{1}', 'a..b', 'a/../b', 'x.lock', 'x/']) {
    const r = run(dir, '--changed-since', name, '--release', 'alpha');
    assert.notEqual(r.status, 0, name);
    assert.match(r.stderr, /is not a valid tag name/, name);
  }
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.equal(git(dir, 'tag').trim(), 'req-baseline-alpha');
});
