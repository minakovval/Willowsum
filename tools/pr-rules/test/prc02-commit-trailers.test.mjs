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
import { ANTHROPIC_NOREPLY_DOMAIN, GITHUB_NOREPLY_DOMAIN, GITHUB_USER_NOREPLY_DOMAIN, serviceEmail } from '../lib/commit-trailers.mjs';
const AGENT_EMAIL = serviceEmail(ANTHROPIC_NOREPLY_DOMAIN);
const GITHUB_EMAIL = serviceEmail(GITHUB_NOREPLY_DOMAIN);
const userEmail = (login, id) => serviceEmail(GITHUB_USER_NOREPLY_DOMAIN, id === undefined ? login : `${id}+${login}`);

const CLI = new URL('../commit-trailers.mjs', import.meta.url).pathname;
const SESSION = 'Claude-Session: https://claude.ai/code/session_01Si6vs2csLKwKTH18L1uNNK';
const good = (family = 'Opus') => `Subject\n\nBody text.\n\nCo-Authored-By: Claude ${family}\n${SESSION}\n`;
const agent = { authorEmail: AGENT_EMAIL, committerName: 'Claude', committerEmail: AGENT_EMAIL, parents: ['p'], subject: 's' };
const owner = { authorEmail: userEmail('owner-login', 1234), committerName: 'owner-login', committerEmail: 'x@example.test', parents: ['p'], subject: 's' };
const c = (base, body) => ({ sha: 'a'.repeat(40), ...base, body });

test('a message with the two exact lines passes, for every family', () => {
  for (const f of ['Opus', 'Sonnet', 'Haiku', 'Fable']) assert.deepEqual(problems(good(f)), [], f);
  assert.deepEqual(problems(`Co-Authored-By: Claude Opus\n${SESSION}`), []); // only trailers, no trailing newline
});

test('the platform form «Claude Opus 5.5 <the platform e-mail>» is refused, naming the version and the e-mail', () => {
  const p = problems(`S\n\nCo-Authored-By: Claude Opus 5.5 <${AGENT_EMAIL}>\n${SESSION}\n`);
  assert.ok(p.some((x) => /e-mail/.test(x)) && p.some((x) => /version/.test(x)), p.join('|'));
});

test('wrong forms: version digits, e-mail, unknown family, lower case, missing or malformed session, order, extra text, no blank line', () => {
  const bad = {
    version: `S\n\nCo-Authored-By: Claude Opus 5\n${SESSION}\n`,
    email: `S\n\nCo-Authored-By: Claude Opus <agent@example.test>\n${SESSION}\n`,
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
  const ghMerge = { authorEmail: owner.authorEmail, committerName: 'GitHub', committerEmail: GITHUB_EMAIL, parents: ['a', 'b'], subject: "Merge branch 'main' into claude/x" };
  assert.equal(classify(c(ghMerge, "Merge branch 'main' into claude/x\n"), 'owner-login'), 'skip-github-merge');
  // the same subject made by an agent with `git merge` is not GitHub's merge
  assert.equal(classify(c({ ...agent, parents: ['a', 'b'], subject: ghMerge.subject }, "Merge branch 'main' into claude/x\n"), 'owner-login'), 'agent');
  // GitHub as committer but one parent (a web edit by the owner) is not an update-branch merge: a human commit
  assert.equal(classify(c({ ...ghMerge, parents: ['a'] }, 'x\n'), 'owner-login'), 'skip-human');
  assert.equal(classify(c(owner, 'Fix typo\n'), 'owner-login'), 'skip-human');
  assert.equal(classify(c(agent, 'No trailers at all\n'), 'owner-login'), 'agent'); // not the owner
  assert.equal(classify(c(owner, `x\n\nCo-Authored-By: Claude Opus 5.5 <${AGENT_EMAIL}>\n`), 'owner-login'), 'agent'); // any Claude line
  assert.equal(classify(c(owner, 'x\n\nclaude-session: https://claude.ai/code/session_1\n'), 'owner-login'), 'agent');
  assert.equal(classify(c({ ...owner, authorEmail: userEmail('other-login') }, 'x\n'), 'owner-login'), 'agent'); // other author
  assert.equal(classify(c({ ...owner, authorEmail: `${userEmail('owner-login')}.evil.invalid` }, 'x\n'), 'owner-login'), 'agent');
});

test('checkCommits counts, skips and names the failing commit; the message gives commit, problem and the two lines', () => {
  const r = checkCommits([c(agent, good()), c(owner, 'human\n'), { ...c(agent, `S\n\nCo-Authored-By: Claude Opus 5.5 <${AGENT_EMAIL}>\n`), sha: 'b'.repeat(40), subject: 'bad one' }], 'owner-login');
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
  const git = (...a) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Claude', GIT_AUTHOR_EMAIL: AGENT_EMAIL, GIT_COMMITTER_NAME: 'Claude', GIT_COMMITTER_EMAIL: AGENT_EMAIL, GIT_AUTHOR_DATE: '2027-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2027-01-01T00:00:00Z' } });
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
    r.write('c', '1'); r.git('add', '.'); r.git('commit', '-qm', `platform form\n\nCo-Authored-By: Claude Opus 5.5 <${AGENT_EMAIL}>\nClaude-Session: https://claude.ai/code/session_x`);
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

// The owner-answers workflow commit (bot/owner-answers, PRC-02 automation 4) has no Claude line and is not an agent commit.
const BOT = '41898282+github-actions[bot]@users.noreply.github.com';
const bot = { authorEmail: BOT, committerName: 'github-actions[bot]', committerEmail: BOT, parents: ['p'], subject: 's' };
test('the workflow bot commit without a Claude line is skipped; a bot-looking commit WITH a Claude line, a merge, a foreign email and a lookalike are not', () => {
  assert.equal(classify(c(bot, 'PRC-02: simple owner answers into the register (bot)'), 'minakovval'), 'skip-bot');
  assert.deepEqual(checkCommits([c(bot, 'x')], 'minakovval').failures, []);
  assert.equal(classify(c(bot, `x\n\nCo-Authored-By: Claude Opus 5.5 <${AGENT_EMAIL}>\n${SESSION}`), 'minakovval'), 'agent');
  assert.equal(classify(c({ ...bot, parents: ['p', 'q'] }, 'x'), 'minakovval'), 'agent');
  assert.equal(classify(c({ ...bot, committerEmail: AGENT_EMAIL }, 'x'), 'minakovval'), 'agent');
  assert.equal(classify(c({ ...bot, authorEmail: '1+github-actions[bot]@users.noreply.github.com.evil.io' }, 'x'), 'minakovval'), 'agent');
});

// The bot skip needs the exact bot committer: a bot author with another GitHub noreply committer is an agent commit.
// Addresses are built at runtime (NFR-15 FR 23), with the userEmail helper above.
test('the bot skip needs the exact bot committer: a bot author with another GitHub noreply committer is an agent commit', () => {
  assert.equal(classify(c({ ...bot, committerEmail: userEmail('owner', 1) }, 'x'), 'minakovval'), 'agent');
  assert.equal(classify(c({ ...bot, committerEmail: userEmail('other-bot[bot]', 1) }, 'x'), 'minakovval'), 'agent');
});
