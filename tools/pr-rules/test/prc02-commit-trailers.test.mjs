// Створено: 2026-12-12
// PRC-02 (owner decision 2026-12-12): the commit-trailers check — every agent commit of a PR ends with exactly
// `Co-Authored-By: Claude <family>` and `Claude-Session: https://claude.ai/code/session_…`.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkCommits, classify, formatFailures, problems } from '../lib/commit-trailers.mjs';

const CLI = new URL('../commit-trailers.mjs', import.meta.url).pathname;
const SESSION = 'Claude-Session: https://claude.ai/code/session_01Si6vs2csLKwKTH18L1uNNK';
const good = (family = 'Opus') => `Subject\n\nBody text.\n\nCo-Authored-By: Claude ${family}\n${SESSION}\n`;
const agent = { authorEmail: 'noreply@anthropic.com', committerName: 'Claude', committerEmail: 'noreply@anthropic.com', parents: ['p'], subject: 's' };
const owner = { authorEmail: '228886988+minakovval@users.noreply.github.com', committerName: 'minakovval', committerEmail: 'x@y.z', parents: ['p'], subject: 's' };
const c = (base, body) => ({ sha: 'a'.repeat(40), ...base, body });

test('a message with the two exact lines passes, for every family', () => {
  for (const f of ['Opus', 'Sonnet', 'Haiku', 'Fable']) assert.deepEqual(problems(good(f)), [], f);
  assert.deepEqual(problems(`Co-Authored-By: Claude Opus\n${SESSION}`), []); // only trailers, no trailing newline
});

test('the platform form «Claude Opus 5.5 <noreply@anthropic.com>» is refused, naming the version and the e-mail', () => {
  const p = problems(`S\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n${SESSION}\n`);
  assert.ok(p.some((x) => /e-mail/.test(x)) && p.some((x) => /version/.test(x)), p.join('|'));
});

test('wrong forms: version digits, e-mail, unknown family, lower case, missing or malformed session, order, extra text, no blank line', () => {
  const bad = {
    version: `S\n\nCo-Authored-By: Claude Opus 5\n${SESSION}\n`,
    email: `S\n\nCo-Authored-By: Claude Opus <a@b.c>\n${SESSION}\n`,
    family: `S\n\nCo-Authored-By: Claude Gemini\n${SESSION}\n`,
    bare: `S\n\nCo-Authored-By: Claude\n${SESSION}\n`,
    lower: `S\n\nco-authored-by: Claude Opus\n${SESSION}\n`,
    trailingSpace: `S\n\nCo-Authored-By: Claude Opus \n${SESSION}\n`,
    noSession: 'S\n\nCo-Authored-By: Claude Opus\n',
    noCo: `S\n\n${SESSION}\n`,
    none: 'S\n\nbody\n',
    badUrl: 'S\n\nCo-Authored-By: Claude Opus\nClaude-Session: http://example.com/x\n',
    order: `S\n\n${SESSION}\nCo-Authored-By: Claude Opus\n`,
    after: `S\n\nCo-Authored-By: Claude Opus\n${SESSION}\nSigned-off-by: x\n`,
    double: `S\n\nCo-Authored-By: Claude Opus\nCo-Authored-By: Claude Sonnet\n${SESSION}\n`,
    noBlank: `S\nCo-Authored-By: Claude Opus\n${SESSION}\n`,
    middle: `S\n\nCo-Authored-By: Claude Opus\n${SESSION}\n\nmore text\n`,
  };
  for (const [name, body] of Object.entries(bad)) assert.ok(problems(body).length > 0, name);
});

test('classify: GitHub update-branch merge and human commits are skipped; agent commits and unsigned agent commits are checked', () => {
  const ghMerge = { authorEmail: owner.authorEmail, committerName: 'GitHub', committerEmail: 'noreply@github.com', parents: ['a', 'b'], subject: "Merge branch 'main' into claude/x" };
  assert.equal(classify(c(ghMerge, "Merge branch 'main' into claude/x\n"), 'minakovval'), 'skip-github-merge');
  // the same subject made by an agent with `git merge` is not GitHub's merge
  assert.equal(classify(c({ ...agent, parents: ['a', 'b'], subject: ghMerge.subject }, "Merge branch 'main' into claude/x\n"), 'minakovval'), 'agent');
  // GitHub as committer but one parent (a web edit by the owner) is not an update-branch merge: a human commit
  assert.equal(classify(c({ ...ghMerge, parents: ['a'] }, 'x\n'), 'minakovval'), 'skip-human');
  assert.equal(classify(c(owner, 'Fix typo\n'), 'minakovval'), 'skip-human');
  assert.equal(classify(c(agent, 'No trailers at all\n'), 'minakovval'), 'agent'); // not the owner
  assert.equal(classify(c(owner, 'x\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n'), 'minakovval'), 'agent'); // any Claude line
  assert.equal(classify(c(owner, 'x\n\nclaude-session: https://claude.ai/code/session_1\n'), 'minakovval'), 'agent');
  assert.equal(classify(c({ ...owner, authorEmail: 'other@users.noreply.github.com' }, 'x\n'), 'minakovval'), 'agent'); // other author
  assert.equal(classify(c({ ...owner, authorEmail: 'minakovval@users.noreply.github.com.evil.io' }, 'x\n'), 'minakovval'), 'agent');
});

test('checkCommits counts, skips and names the failing commit; the message gives commit, problem and the two lines', () => {
  const r = checkCommits([c(agent, good()), c(owner, 'human\n'), { ...c(agent, 'S\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n'), sha: 'b'.repeat(40), subject: 'bad one' }], 'minakovval');
  assert.equal(r.checked, 2);
  assert.equal(r.skipped.length, 1);
  assert.equal(r.failures.length, 1);
  const text = formatFailures(r.failures);
  assert.match(text, /Commit bbbbbbbbbbbb «bad one»/);
  assert.match(text, /e-mail/);
  assert.match(text, /Co-Authored-By: Claude <family>\n.*Claude-Session: https:\/\/claude\.ai\/code\/session_<id>/);
});

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'trailers-'));
  const git = (...a) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Claude', GIT_AUTHOR_EMAIL: 'noreply@anthropic.com', GIT_COMMITTER_NAME: 'Claude', GIT_COMMITTER_EMAIL: 'noreply@anthropic.com', GIT_AUTHOR_DATE: '2027-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2027-01-01T00:00:00Z' } });
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'a'), '1');
  git('add', '.'); git('commit', '-qm', 'old commit without trailers'); // on the base: never checked
  git('checkout', '-q', '-b', 'pr');
  return { dir, git, write: (n, s) => writeFileSync(path.join(dir, n), s) };
}
const run = (dir, ...args) => spawnSync('node', [CLI, ...args], { cwd: dir, encoding: 'utf8' });

test('CLI: only base..head is checked; a good PR exits 0, a bad commit exits 1 naming it; a merge of main with the trailers passes', () => {
  const r = repo();
  try {
    r.write('b', '1'); r.git('add', '.'); r.git('commit', '-qm', `PR work\n\nCo-Authored-By: Claude Sonnet\n${SESSION}`);
    const ok = run(r.dir, 'main', 'pr');
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /1 agent commit\(s\) checked/);
    // main moves on; the PR merges it with `git merge` (sync-branch) and the merge commit carries the trailers
    r.git('checkout', '-q', 'main'); r.write('m', '1'); r.git('add', '.'); r.git('commit', '-qm', 'main moves on, no trailers');
    r.git('checkout', '-q', 'pr');
    r.git('merge', '--no-ff', '-q', '-m', `Merge origin/main into pr\n\nCo-Authored-By: Claude Sonnet\n${SESSION}`, 'main');
    assert.equal(run(r.dir, 'main', 'pr').status, 0);
    r.write('c', '1'); r.git('add', '.'); r.git('commit', '-qm', 'platform form\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\nClaude-Session: https://claude.ai/code/session_x');
    const bad = run(r.dir, 'main', 'pr');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /«platform form»/);
    assert.match(bad.stderr, /Claude-Session: https:\/\/claude\.ai\/code\/session_<id>/);
    // a merge made by `git merge` without the trailers fails too
    r.git('reset', '-q', '--hard', 'HEAD~1');
    r.git('checkout', '-q', 'main'); r.write('n', '1'); r.git('add', '.'); r.git('commit', '-qm', 'more');
    r.git('checkout', '-q', 'pr'); r.git('merge', '--no-ff', '-q', '-m', 'Merge origin/main into pr', 'main');
    assert.equal(run(r.dir, 'main', 'pr').status, 1);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('CLI: wrong usage and option-like refs exit 2', () => {
  const r = repo();
  try {
    assert.equal(run(r.dir).status, 2);
    assert.equal(run(r.dir, '--output=x', 'pr').status, 2);
    assert.equal(run(r.dir, 'main', 'nope').status, 2);
    assert.equal(run(r.dir, 'main', 'pr', '--owner', 'a b').status, 2);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('the PR checks workflow runs the check on base..head, from event values passed through env, never through ${{ }} in run', () => {
  const yml = readFileSync(new URL('../../../.github/workflows/pr-checks.yml', import.meta.url), 'utf8');
  const m = /- name: Agent commits end with the two trailer lines\n((?:        .*\n|\n)+)/.exec(yml);
  assert.ok(m, 'step exists');
  assert.match(m[1], /run: node tools\/pr-rules\/commit-trailers\.mjs "origin\/\$BASE_REF" "\$HEAD_SHA"/);
  assert.doesNotMatch(m[1].split('run:')[1], /\$\{\{/);
});
