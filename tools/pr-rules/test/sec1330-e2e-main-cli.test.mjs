// Security review #1330: the `e2e-main` command end to end (job `decide` of e2e-main.yml). Every way the decision can
// fail must run the e2e (fail closed), and the outputs read by `e2e` and `alert` carry nothing but the decision and a
// 40-hex SHA. A local HTTP server stands in for api.github.com (127.0.0.1 only); git runs in a throw-away repository.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const INDEX = new URL('../index.mjs', import.meta.url).pathname;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** A repository with two commits: `first` adds apps/web/src/a.ts, `second` moves it to docs/a.md. */
function repoWithRename() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec1330-git-'));
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  git(dir, 'config', 'user.name', 'test');
  fs.mkdirSync(path.join(dir, 'apps/web/src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'apps/web/src/a.ts'), 'export const a = 1;\n'.repeat(20));
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'first');
  const first = git(dir, 'rev-parse', 'HEAD');
  fs.mkdirSync(path.join(dir, 'docs'));
  git(dir, 'mv', 'apps/web/src/a.ts', 'docs/a.md');
  git(dir, 'commit', '-qm', 'second');
  return { dir, first, second: git(dir, 'rev-parse', 'HEAD') };
}

/** Runs `e2e-main` against a fake API whose last green run has `headSha`; returns the parsed $GITHUB_OUTPUT. */
async function decideWith({ headSha, cwd, sha, repository = 'o/r', event = 'schedule' }) {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.includes('/actions/workflows/e2e-main.yml/runs')) {
      return res.end(JSON.stringify({ workflow_runs: [{ id: 2, head_sha: headSha, conclusion: 'success' }] }));
    }
    if (req.url.includes('/actions/runs/2/jobs')) return res.end(JSON.stringify({ jobs: [{ name: 'e2e', conclusion: 'success' }] }));
    return res.writeHead(404).end('{"message":"Not Found"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sec1330-out-')), 'output');
  fs.writeFileSync(out, '');
  const env = {
    PATH: process.env.PATH,
    PR_RULES_RETRY_MS: '1',
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_TOKEN: 'test-token-not-real',
    GITHUB_EVENT_NAME: event,
    GITHUB_RUN_ID: '9',
    GITHUB_SHA: sha ?? 'HEAD',
    GITHUB_OUTPUT: out,
    ...(repository ? { GITHUB_REPOSITORY: repository } : {}),
  };
  await new Promise((resolve) => execFile(process.execPath, [INDEX, 'e2e-main'], { env, cwd }, resolve));
  server.close();
  // As the runner reads $GITHUB_OUTPUT: line by line, a later `name=` wins.
  const outputs = {};
  for (const line of fs.readFileSync(out, 'utf8').split('\n')) {
    const m = /^([^=]+)=(.*)$/.exec(line);
    if (m) outputs[m[1]] = m[2];
  }
  return outputs;
}

test('sec1330: a decision that throws (no repository, API unreachable) runs the e2e', async () => {
  const { dir } = repoWithRename();
  const o = await decideWith({ headSha: 'a'.repeat(40), cwd: dir, repository: '' });
  assert.equal(o.needed, 'true');
  assert.equal(o.base, '');
});

test('sec1330: a last green SHA that git cannot diff (rewritten main) runs the e2e', async () => {
  const { dir } = repoWithRename();
  const o = await decideWith({ headSha: 'f'.repeat(40), cwd: dir });
  assert.equal(o.needed, 'true');
});

test('sec1330: a file moved out of app code still counts (both names of a rename)', async () => {
  const { dir, first, second } = repoWithRename();
  const o = await decideWith({ headSha: first, sha: second, cwd: dir });
  assert.equal(o.needed, 'true');
  assert.equal(o.base, first);
});

test('sec1330: a base that is not a 40-hex SHA reaches no output, and cannot add or override one', async () => {
  const { dir } = repoWithRename();
  const o = await decideWith({ headSha: 'zz\nneeded=false\nbase=$(id)', cwd: dir });
  assert.equal(o.needed, 'true');
  assert.equal(o.base, '');
  assert.deepEqual(Object.keys(o).sort(), ['base', 'needed', 'reason']);
});
