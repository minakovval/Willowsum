// PRC-02 (owner decision 2026-12-26): every piece of work is estimated before it is done. The first non-merge commit
// of the branch is empty and carries the SP line of the PR body; the pure rule, then `description` and `local`.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SP_FIRST_CUTOFF, spFirstProblems } from '../lib/sp-first.mjs';

const INDEX = new URL('../index.mjs', import.meta.url).pathname;
const SP = 'SP: 2 (P10 150 · P50 260 · P90 450 рядків)';
const NEW = '2026-12-27T00:00:00Z';
const BODY = `Вид роботи: накладні\n${SP}\n## Requirement\nx\n## Acceptance criteria covered\nx\n## How it was tested\n- [x] node --test\n## Sensitive areas touched\n- [x] Pipeline\n`;

const sha = (c) => c.repeat(40);
const commit = (c, message, extra = {}) => ({ sha: sha(c), message, parents: [{ sha: sha('0') }], empty: false, ...extra });
const first = (message = `PRC-02: estimate\n\n${SP}\n`, extra = {}) => commit('a', message, { empty: true, ...extra });
const check = (commits, o = {}) => spFirstProblems({ commits, body: BODY, createdAt: NEW, ...o });

test('PRC-02 SP first: an empty first commit with the body\'s line passes, whatever follows', () => {
  assert.deepEqual(check([first(), commit('b', 'PRC-02: work')]), []);
});

test('PRC-02 SP first: the cutoff is 2026-12-27; older PRs and PRs without a date are exempt', () => {
  assert.equal(SP_FIRST_CUTOFF, '2026-12-27T00:00:00Z');
  const bad = [commit('a', 'PRC-02: work')];
  assert.deepEqual(check(bad, { createdAt: '2026-12-26T23:59:59Z' }), []);
  assert.deepEqual(check(bad, { createdAt: undefined }), []);
  assert.ok(check(bad).length > 0);
});

test('PRC-02 SP first: a documents-only PR is exempt', () => {
  assert.deepEqual(check([commit('a', 'PRC-02: text')], { documentsOnly: true }), []);
});

test('PRC-02 SP first: a first commit with changes fails and says how to fix it; a later empty one does not help', () => {
  const found = check([first(undefined, { empty: false }), first()]);
  assert.equal(found.length, 1);
  assert.match(found[0], /aaaaaaa.*changes files/);
  assert.match(found[0], /git commit --allow-empty/);
});

test('PRC-02 SP first: emptiness not known, or no commits, fails closed', () => {
  assert.match(check([first(undefined, { empty: undefined })]).join(), /cannot tell/);
  assert.match(check([]).join(), /no commit/);
  assert.match(check(undefined).join(), /no commit/);
});

test('PRC-02 SP first: the message needs one valid SP line', () => {
  for (const message of ['PRC-02: estimate', 'x\n\nSP: 2', `x\n\n${SP}\n${SP}`, `x\n\n<!-- ${SP} -->`]) {
    const found = check([first(message)]);
    assert.equal(found.length, 1, message);
    assert.match(found[0], /no valid «SP:» line/);
  }
});

test('PRC-02 SP first: SP, P10, P50 and P90 must each equal the body\'s', () => {
  for (const other of [
    'SP: 3 (P10 150 · P50 260 · P90 450)',
    'SP: 2 (P10 151 · P50 260 · P90 450)',
    'SP: 2 (P10 150 · P50 261 · P90 450)',
    'SP: 2 (P10 150 · P50 260 · P90 451)',
  ]) {
    const found = check([first(`x\n\n${other}`)]);
    assert.equal(found.length, 1, other);
    assert.match(found[0], /differs from the PR body/);
  }
  assert.deepEqual(check([first('x\n\n**SP:** 2 (P10 150, P50 260, P90 450)')]), []);
});

test('PRC-02 SP first: a body without a valid line is left to the SP-line check', () => {
  assert.deepEqual(check([first()], { body: 'x' }), []);
});

test('PRC-02 SP first: a sync merge of main is skipped, also when it is listed first', () => {
  const merge = commit('m', 'Merge main', { parents: [{ sha: sha('1') }, { sha: sha('2') }] });
  assert.deepEqual(check([merge, first(), merge]), []);
});

test('PRC-02 SP first: untrusted commit text cannot write a workflow command', () => {
  const found = check([commit('a', 'x', { sha: '::error::\n', empty: false })]);
  assert.doesNotMatch(found.join(), /::|\n/);
});

// --- `description` end to end, against a local stand-in for api.github.com (127.0.0.1 only) ---

async function describePr({ commits, trees = {}, files = [{ filename: 'apps/web/src/x.ts', status: 'modified' }], createdAt = NEW }) {
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url);
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/repos/o/r/pulls/5/files')) return res.end(JSON.stringify(files));
    if (commits && req.url.startsWith('/repos/o/r/pulls/5/commits')) {
      return res.end(JSON.stringify(commits.map((c) => ({ sha: c.sha, parents: c.parents.map((s) => ({ sha: s })), commit: { message: c.message, tree: { sha: c.tree } } }))));
    }
    const git = /^\/repos\/o\/r\/git\/commits\/([0-9a-f]{40})$/.exec(req.url);
    if (git && trees[git[1]]) return res.end(JSON.stringify({ tree: { sha: trees[git[1]] } }));
    return res.writeHead(404).end('{"message":"Not Found"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-rules-spfirst-'));
  const event = path.join(dir, 'event.json');
  const pr = { number: 5, created_at: createdAt, title: 'PRC-02: x', body: `Напрям: Планування\nРядок плану: поза планом\n${BODY}`, changed_files: files.length, base: { sha: sha('b'), ref: 'main' }, head: { repo: { full_name: 'o/r' } } };
  fs.writeFileSync(event, JSON.stringify({ pull_request: pr }));
  const env = { PATH: process.env.PATH, PR_RULES_RETRY_MS: '1', GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 'test-token-not-real', GITHUB_EVENT_PATH: event };
  const result = await new Promise((resolve) => execFile(process.execPath, [INDEX, 'description'], { env }, (err, stdout) => resolve({ code: err?.code ?? 0, stdout })));
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...result, asked };
}
const apiCommit = (tree) => ({ sha: sha('a'), parents: [sha('0')], message: `x\n\n${SP}`, tree });

test('PRC-02 SP first: `description` compares the first commit\'s tree with its parent\'s', async () => {
  const trees = { [sha('0')]: sha('7') };
  const ok = await describePr({ commits: [apiCommit(sha('7'))], trees });
  assert.doesNotMatch(ok.stdout, /SP before work/);
  assert.ok(ok.asked.some((u) => u.startsWith('/repos/o/r/pulls/5/commits')));
  const bad = await describePr({ commits: [apiCommit(sha('8'))], trees });
  assert.equal(bad.code, 1);
  assert.match(bad.stdout, /^::error::SP before work: .*changes files/m);
});

test('PRC-02 SP first: `description` fails when the commits or the parent cannot be read', async () => {
  for (const r of [await describePr({}), await describePr({ commits: [apiCommit(sha('7'))] })]) {
    assert.equal(r.code, 1, r.stdout);
    assert.match(r.stdout, /^::error::SP before work: the PR's commits could not be read/m);
  }
});

test('PRC-02 SP first: `description` does not ask for the commits of an exempt PR', async () => {
  for (const o of [{ createdAt: '2026-12-26T12:00:00Z' }, { files: [{ filename: 'docs/x.md', status: 'modified' }] }]) {
    const r = await describePr(o);
    assert.ok(!r.asked.some((u) => u.includes('/commits')), r.asked.join());
    assert.doesNotMatch(r.stdout, /SP before work/);
  }
});

// --- `local` through git; the clock of the child is set after the cutoff by a preload ---

const CLOCK = `data:text/javascript,const R=Date;globalThis.Date=class extends R{constructor(...a){if(a.length)super(...a);else super('2027-01-02T00:00:00Z')}}`;

function localRun(steps) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-rules-spfirst-local-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  const change = (rel) => {
    write(rel, `${rel}\n`);
    git('add', rel);
    git('commit', '-q', '-m', `change ${rel}`);
  };
  git('init', '-q', '-b', 'main');
  write('docs/requirements/prc/PRC-02.md', '# PRC-02\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'work');
  steps({ git, change });
  const body = path.join(os.tmpdir(), `${path.basename(root)}-body.md`);
  fs.writeFileSync(body, BODY);
  let out;
  try {
    out = execFileSync(process.execPath, ['--import', CLOCK, INDEX, 'local', '--root', root, '--base', 'main', '--title', 'PRC-02: x', '--body-file', body], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  } catch (e) {
    out = e.stdout;
  }
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(body);
  return out;
}
const estimate = (git) => git('commit', '-q', '--allow-empty', '-m', `PRC-02: estimate\n\n${SP}`);

test('PRC-02 SP first: `local` passes an estimate-first branch, also after a sync merge of main', () => {
  const out = localRun(({ git, change }) => {
    estimate(git);
    change('apps/web/src/x.ts');
    git('checkout', '-q', 'main');
    change('apps/web/src/y.ts');
    git('checkout', '-q', 'work');
    git('merge', '-q', '--no-ff', '-m', 'Merge main', 'main');
  });
  assert.doesNotMatch(out, /SP before work/, out);
});

test('PRC-02 SP first: `local` fails when the work was committed first', () => {
  const out = localRun(({ git, change }) => {
    change('apps/web/src/x.ts');
    estimate(git);
  });
  assert.match(out, /^ERROR SP before work: .*changes files/m);
});
