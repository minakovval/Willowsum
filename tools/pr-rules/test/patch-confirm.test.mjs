// Створено: 2027-01-02 · Оновлено: 2027-01-02
// A fix equal to the reviewers' marked patches is confirmed by the script (PRC-02): a real throwaway repository,
// canned GitHub answers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { main, syncConfirm } from '../lib/merge-ready.mjs';
import { diffBlocks, hasMarker } from '../lib/patch-confirm.mjs';

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** `old` is the reviewed head, `head` the branch after `fix` (a map of file to new text) is committed. */
function repo(fix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-confirm-test-'));
  dirs.push(dir);
  const git = (args, input) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const commit = (files) => {
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
    git(['add', '-A']); git(['commit', '-q', '-m', 'c']);
    return git(['rev-parse', 'HEAD']).trim();
  };
  git(['init', '-q', '-b', 'main']);
  commit({ 'README.md': 'base\n', 'apps/other.ts': 'o\n' });
  git(['checkout', '-q', '-b', 'pr']);
  const old = commit({ 'apps/a.ts': '1\n2\n3\n' });
  const head = commit(fix);
  return { dir, git, old, head, patch: git(['diff', old, head]) };
}

const OWNER = { login: 'o' };
const CHECKS = ['requirements', 'web'].map((name, i) => ({ id: i + 1, name, status: 'completed', conclusion: 'success', started_at: '2027-01-02T00:00:00Z', check_suite: { id: 1 } }));
const review = (id, commit, verdict, patch, mark = true) => ({
  id, commit_id: commit, state: 'COMMENTED', user: OWNER, submitted_at: `2027-01-02T00:00:0${id}Z`,
  body: [`Reviewed head: ${commit}`, patch ? `\`\`\`diff\n${patch}\`\`\`` : '', mark ? 'Patch closes review: yes' : '', verdict].join('\n'),
});

function world(r, reviews, { labels = [], files = ['apps/a.ts'], runs = CHECKS } = {}) {
  const posted = [];
  const gh = async (args) => {
    if (args[0] === '-X') { if (args[1] === 'POST') posted.push(args.at(-1).slice('body='.length)); return '{}'; }
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify({ state: 'open', draft: false, additions: 900, deletions: 0, head: { sha: r.head }, base: { repo: { owner: OWNER } }, labels: labels.map((name) => ({ name })), body: '' });
    if (p.includes('/reviews')) return JSON.stringify([reviews]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: runs }]);
    if (p.includes('/actions/runs?head_sha=')) return JSON.stringify([{ workflow_runs: [] }]);
    if (p.includes('/files')) return JSON.stringify([files.map((filename) => ({ filename, additions: 450, deletions: 0 }))]);
    if (p.includes('/comments')) return JSON.stringify([[]]);
    throw new Error(`unexpected ${p}`);
  };
  return { gh, posted };
}
const run = (r, w, over = {}) => syncConfirm(7, { gh: w.gh, git: r.git, cwd: r.dir, fetch: false, base: 'main', ...over });
const FIX = { 'apps/a.ts': '1\ntwo\n3\n', 'apps/a.test.ts': 'test\n' };

test('the branch equals the marked patch: the verdict is posted on the head', async () => {
  const r = repo(FIX);
  const w = world(r, [review(1, r.old, 'Verdict: Changes requested', r.patch)]);
  const res = await run(r, w);
  assert.equal(res.posted, 1, res.lines.join('\n'));
  assert.match(w.posted[0], new RegExp(`Reviewed head: ${r.head}[^]*Verdict: Ready$`));
});

test('a sensitive PR gets both verdicts; a patch that adds a new non-test file outside the PR gets none', async () => {
  const both = (r) => [review(1, r.old, 'Verdict: Changes requested', r.patch), review(2, r.old, 'Security verdict: Ready', '', false)];
  const r = repo(FIX);
  const w = world(r, both(r), { labels: ['sensitive'] });
  assert.equal((await run(r, w)).posted, 2);
  assert.match(w.posted[1], /Security verdict: Ready$/);
  const extra = repo({ ...FIX, 'apps/new.ts': 'x\n' });
  const w2 = world(extra, both(extra), { labels: ['sensitive'] });
  assert.match((await run(extra, w2)).lines[0], /files outside the PR: apps\/new\.ts/);
  assert.equal(w2.posted.length, 0);
});

test('sensitive PR: a file the patches add is outside the PR although the head\'s file list holds it', async () => {
  for (const file of ['apps/new.ts', 'apps/other.ts']) {
    const r = repo({ ...FIX, [file]: 'x\n' });
    // GitHub's `pulls/{n}/files` describes the head
    const w = world(r, [review(1, r.old, 'Verdict: Changes requested', r.patch), review(2, r.old, 'Security verdict: Ready', '', false)], { labels: ['sensitive'], files: ['apps/a.ts', 'apps/a.test.ts', file] });
    assert.match((await run(r, w)).lines[0], /files outside the PR/);
    assert.equal(w.posted.length, 0);
  }
});

test('nothing is posted without the marker, for a different fix, for a second unmarked «Changes requested» or red CI', async () => {
  const r = repo(FIX);
  const more = repo({ ...FIX, 'apps/b.ts': 'b\n' });
  const red = [...CHECKS, { ...CHECKS[0], id: 9, name: 'api', conclusion: 'failure' }];
  const cases = [
    [r, [review(1, r.old, 'Verdict: Changes requested', r.patch, false)], {}, /no latest «Verdict: Ready»/],
    [more, [review(1, more.old, 'Verdict: Changes requested', r.patch)], {}, /differs from the patches/],
    [r, [review(1, r.old, 'Verdict: Changes requested', r.patch), review(2, r.old, 'Security verdict: Changes requested', '', false)], { labels: ['sensitive'] }, /review 2 .* has no «Patch closes/],
    [r, [review(1, r.old, 'Verdict: Changes requested', '')], {}, /no ```diff block/],
    [r, [review(1, r.old, 'Verdict: Changes requested', r.patch)], { runs: red }, /not green/],
  ];
  for (const [at, reviews, opts, text] of cases) {
    const w = world(at, reviews, opts);
    assert.match((await run(at, w)).lines[0], text);
    assert.equal(w.posted.length, 0);
  }
});

test('--patch-check says only whether a confirmation is pending and posts nothing', async () => {
  const r = repo(FIX);
  for (const [mark, expected] of [[true, /^PATCH-CONFIRM PENDING$/], [false, /no patch confirmation pending/]]) {
    const w = world(r, [review(1, r.old, 'Verdict: Changes requested', r.patch, mark)], { runs: [] });
    const lines = [];
    assert.equal(await main(['--patch-check', '7'], { gh: w.gh, git: r.git, syncOptions: { cwd: r.dir, fetch: false }, out: (s) => lines.push(s) }), 0);
    assert.match(lines[0], expected);
    assert.equal(w.posted.length, 0);
  }
});

test('the marker is read outside quotes and code only; diff blocks survive CRLF', () => {
  assert.equal(hasMarker('Patch closes review: yes\n'), true);
  assert.equal(hasMarker('> Patch closes review: yes\n```\nPatch closes review: yes\n```\n'), false);
  assert.deepEqual(diffBlocks('a\r\n```diff\r\n+x\r\n```\r\n'), ['+x\n']);
});

test('a patch in any other fence is never skipped: a half-applied fix gets no verdict', async () => {
  const r = repo(FIX);
  for (const other of ['  ```diff\n  +x\n  ```', '- ```diff\n+x\n```', '````diff\n+x\n````', '~~~diff\n+x\n~~~', '```diff \n+x\n```', '```patch\n+x\n```', '```diff\n+x']) {
    const first = review(1, r.old, 'Verdict: Changes requested', r.patch);
    const w = world(r, [{ ...first, body: `${first.body}\n\n${other}` }]);
    assert.match((await run(r, w)).lines[0], /not a closed, unindented/, other);
    assert.equal(w.posted.length, 0);
  }
});

test('no verdict after a merge, for a rewritten branch or for verdicts on different heads', async () => {
  const refused = async (r, reviews, opts, text) => {
    const w = world(r, reviews, opts);
    assert.match((await run(r, w)).lines[0], text);
    assert.equal(w.posted.length, 0);
  };
  const merged = repo(FIX);
  merged.git(['checkout', '-q', 'main']);
  merged.git(['commit', '-q', '--allow-empty', '-m', 'main moves']);
  merged.git(['checkout', '-q', 'pr']);
  merged.git(['merge', '-q', '--no-edit', 'main']);
  merged.head = merged.git(['rev-parse', 'HEAD']).trim();
  await refused(merged, [review(1, merged.old, 'Verdict: Changes requested', merged.patch)], {}, /a merge since/);
  const rewritten = repo(FIX);
  const gone = rewritten.head;
  rewritten.git(['reset', '-q', '--hard', rewritten.old]);
  rewritten.git(['commit', '-q', '--amend', '-m', 'rewritten']);
  rewritten.head = rewritten.git(['rev-parse', 'HEAD']).trim();
  await refused(rewritten, [review(1, gone, 'Verdict: Changes requested', rewritten.patch)], {}, /not an ancestor/);
  const split = repo(FIX);
  await refused(split, [review(1, split.old, 'Verdict: Changes requested', split.patch), review(2, split.head, 'Security verdict: Ready', '', false)], { labels: ['sensitive'] }, /the verdicts name different heads/);
});
