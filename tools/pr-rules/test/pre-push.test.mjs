// PRC-02 (#2766 item 2, proposal 23 and the warning on a push into a Ready PR; owner, 2027-01-02): the git pre-push
// hook checks the open PR's title and description before the branch goes out, and only warns about the rest.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pushedBranches, prePush } from '../lib/pre-push.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const ZERO = '0'.repeat(40);
const line = (ref, local = HEAD, remote = OLD) => `refs/heads/${ref} ${local} refs/heads/${ref} ${remote}\n`;

function run({ stdin = line('claude/x'), pr = { number: 7, draft: true, title: 'PRC-02: x', body: 'b' }, running = 0, check = { errors: [] }, commits = ['fix'], head = HEAD, env = {} } = {}) {
  const out = [];
  const checked = [];
  const code = prePush({
    stdin,
    env,
    out: (l) => out.push(l),
    head: () => head,
    pushed: () => commits,
    openPr: () => (pr instanceof Error ? (() => { throw pr; })() : pr),
    runningRuns: () => running,
    checkForm: (p) => (checked.push(p.number), check),
  });
  return { code, text: out.join('\n'), checked };
}

test('pre-push: only branches are read; deletes, tags and main are skipped', () => {
  const stdin = line('claude/x') + line('main') + line('gone', ZERO) + `refs/tags/v1 ${HEAD} refs/tags/v1 ${ZERO}\n`;
  assert.deepEqual(pushedBranches(stdin), [{ branch: 'claude/x', local: HEAD, remote: OLD }]);
});

test('pre-push: errors in the PR title or description stop the push and name the bypass', () => {
  const r = run({ check: { errors: ['ERROR no SP line'] } });
  assert.equal(r.code, 1);
  assert.match(r.text, /ERROR no SP line/);
  assert.match(r.text, /--no-verify/);
});

test('pre-push: a passing description lets the push go', () => {
  const r = run();
  assert.equal(r.code, 0);
  assert.deepEqual(r.checked, [7]);
});

test('pre-push: a branch with no open PR is not checked', () => {
  const r = run({ pr: null });
  assert.equal(r.code, 0);
  assert.deepEqual(r.checked, []);
});

test('pre-push: a branch that is not the checked-out one is not checked, and it says so', () => {
  const r = run({ head: OLD });
  assert.deepEqual(r.checked, []);
  assert.match(r.text, /not checked out/);
});

test('pre-push: when GitHub or the check cannot be run, the push goes with a note', () => {
  const r = run({ pr: new Error('no network') });
  assert.equal(r.code, 0);
  assert.match(r.text, /not checked: no network/);
  const s = run({ check: { errors: [], failed: 'boom' } });
  assert.equal(s.code, 0);
  assert.match(s.text, /not checked: boom/);
});

test('pre-push: a run still going on the branch is named', () => {
  assert.match(run({ running: 2 }).text, /WARNING .*2 CI runs? .*still going/);
});

test('pre-push: a push into a Ready PR without a written reason warns and does not stop', () => {
  const pr = { number: 7, draft: false, title: 't', body: 'b' };
  const r = run({ pr });
  assert.equal(r.code, 0);
  assert.match(r.text, /WARNING PR #7 is Ready/);
  assert.match(r.text, /Push-Reason:/);
  assert.doesNotMatch(run({ pr, commits: ['fix\n\nPush-Reason: review finding'] }).text, /is Ready/);
  assert.doesNotMatch(run({ pr, commits: ['fix\n\nПричина пушу: конфлікт'] }).text, /is Ready/);
  assert.doesNotMatch(run({ pr, commits: [] }).text, /is Ready/, 'only merges of main');
  assert.match(run({ pr, commits: ['fix\n\nPush-Reason:   '] }).text, /is Ready/);
  assert.doesNotMatch(run({ commits: ['fix'] }).text, /is Ready/, 'a draft');
});

test('pre-push: CI jobs are left alone', () => {
  const r = run({ env: { GITHUB_ACTIONS: 'true' }, check: { errors: ['ERROR x'] } });
  assert.equal(r.code, 0);
  assert.deepEqual(r.checked, []);
});

test('pre-push: the hook is executable and calls the command', () => {
  const file = path.join(ROOT, '.githooks/pre-push');
  assert.match(fs.readFileSync(file, 'utf8'), /^exec node tools\/pr-rules\/index\.mjs pre-push$/m);
  assert.ok(fs.statSync(file).mode & 0o111, 'executable');
});

test('pre-push: a PR older than a rule is not held to it (`local --created-at`)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-push-test-'));
  try {
    const body = path.join(dir, 'body');
    fs.writeFileSync(body, 'b');
    const local = (...more) =>
      spawnSync(process.execPath, [path.join(ROOT, 'tools/pr-rules/index.mjs'), 'local', '--title', 'PRC-02: x', '--body-file', body, '--base', 'HEAD', ...more], { encoding: 'utf8' }).stdout;
    assert.match(local(), /Напрям:/);
    assert.doesNotMatch(local('--created-at', '2026-12-11T00:00:00Z'), /Напрям:/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
