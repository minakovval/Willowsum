// Створено: 2026-12-12
// PRC-02, security review of #1672: commit messages are untrusted input of the commit-trailers check.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { classify, problems } from '../lib/commit-trailers.mjs';
import { ANTHROPIC_NOREPLY_DOMAIN, GITHUB_NOREPLY_DOMAIN, GITHUB_USER_NOREPLY_DOMAIN, serviceEmail } from '../lib/commit-trailers.mjs';
const AGENT_EMAIL = serviceEmail(ANTHROPIC_NOREPLY_DOMAIN);
const GITHUB_EMAIL = serviceEmail(GITHUB_NOREPLY_DOMAIN);
const userEmail = (login, id) => serviceEmail(GITHUB_USER_NOREPLY_DOMAIN, id === undefined ? login : `${id}+${login}`);

const CLI = new URL('../commit-trailers.mjs', import.meta.url).pathname;
const SESSION = 'Claude-Session: https://claude.ai/code/session_abc';
const c = (base, body) => ({ sha: 'a'.repeat(40), authorEmail: AGENT_EMAIL, committerName: 'Claude', committerEmail: AGENT_EMAIL, parents: ['p'], subject: 's', ...base, body });

test('a merge committed as «GitHub» with another e-mail is not GitHub\'s update-branch merge', () => {
  const merge = { parents: ['a', 'b'], committerName: 'GitHub', committerEmail: AGENT_EMAIL, subject: "Merge branch 'main' into claude/x" };
  assert.equal(classify(c(merge, "Merge branch 'main' into claude/x\n"), 'minakovval'), 'agent');
});

test('the session line needs an id and nothing after it', () => {
  assert.ok(problems('S\n\nCo-Authored-By: Claude Opus\nClaude-Session: https://claude.ai/code/session_\n').length > 0, 'empty id');
  assert.ok(problems(`S\n\nCo-Authored-By: Claude Opus\n${SESSION} extra\n`).length > 0, 'text after the id');
});

test('a control character in a shown line is escaped, so it cannot start a workflow command', () => {
  const p = problems(`S\n\nCo-Authored-By: Claude Opus 5\r::warning::injected\n${SESSION}\n`);
  assert.ok(p.length > 0);
  for (const x of p) assert.doesNotMatch(x, /[\u0000-\u001f]/, x);
});

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'trailers-sec-'));
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Claude', GIT_AUTHOR_EMAIL: AGENT_EMAIL, GIT_COMMITTER_NAME: 'Claude', GIT_COMMITTER_EMAIL: AGENT_EMAIL, GIT_AUTHOR_DATE: '2027-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2027-01-01T00:00:00Z' };
  const git = (...a) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', env });
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'a'), '1'); git('add', '.'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'pr');
  const commit = (name, msg) => { writeFileSync(path.join(dir, name), name); writeFileSync(path.join(dir, '.msg'), msg); git('add', name); git('commit', '-q', '-F', '.msg'); };
  return { dir, commit };
}
const run = (dir) => spawnSync('node', [CLI, 'main', 'pr'], { cwd: dir, encoding: 'utf8' });

test('a record separator (0x1E) in a message neither hides the text after the trailers nor crashes the check', () => {
  const r = repo();
  try {
    r.commit('b', `hidden tail\n\nCo-Authored-By: Claude Opus\n${SESSION}\n\x1e\nmore text after the trailers\n`);
    const res = run(r.dir);
    assert.equal(res.status, 1, res.stdout + res.stderr); // a wrong trailer, not a crash (2)
    assert.match(res.stderr, /last two lines/);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('a message that ends in a record separator after the trailers fails', () => {
  const r = repo();
  try {
    r.commit('b', `tail\n\nCo-Authored-By: Claude Opus\n${SESSION}\n\x1e`);
    assert.equal(run(r.dir).status, 1);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('the workflow-command line escapes CR, LF and %', () => {
  const r = repo();
  try {
    r.commit('b', `cr\n\nCo-Authored-By: Claude Opus 5 100%\r::warning::injected\n${SESSION}\n`);
    const res = run(r.dir);
    assert.equal(res.status, 1);
    const line = res.stdout.split('\n').find((l) => l.startsWith('::error'));
    assert.ok(line, res.stdout);
    assert.doesNotMatch(line, /\r/);
    assert.doesNotMatch(res.stdout + res.stderr, /\r::warning::/);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('the service identities are pinned: tests build fixtures from the constants, so their values are checked here (domains, no address literal)', () => {
  assert.equal(GITHUB_NOREPLY_DOMAIN, 'github.com');
  assert.equal(GITHUB_USER_NOREPLY_DOMAIN, 'users.noreply.github.com');
  assert.equal(ANTHROPIC_NOREPLY_DOMAIN, 'anthropic.com');
});

test('the owner pattern matches the dots of its domain literally: a look-alike with another character in their place is not the owner', () => {
  const human = (authorEmail) => c({ authorEmail, committerName: 'owner-login' }, 'Fix typo\n');
  assert.equal(classify(human(userEmail('owner-login', 1234)), 'owner-login'), 'skip-human');
  for (const ch of ['x', '-', '0']) {
    const look = serviceEmail(GITHUB_USER_NOREPLY_DOMAIN.replaceAll('.', ch), 'owner-login');
    assert.equal(classify(human(look), 'owner-login'), 'agent', look);
  }
});
