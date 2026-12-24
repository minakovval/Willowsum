// Security review #92: `changes` fails closed end to end — an API error or a list shorter than the PR's
// changed_files runs every heavy job. A local HTTP server stands in for api.github.com (127.0.0.1 only).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const INDEX = new URL('../index.mjs', import.meta.url).pathname;

async function changes({ status = 200, files, changedFiles, draft, live, liveStatus = 200 }) {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/repos/o/r/pulls/5/files')) return res.writeHead(status).end(JSON.stringify(status === 200 ? files : { message: 'boom' }));
    if (req.url === '/repos/o/r/pulls/5' && live) return res.writeHead(liveStatus).end(JSON.stringify(live));
    return res.writeHead(404).end('{"message":"Not Found"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec92-'));
  const event = path.join(dir, 'event.json');
  const output = path.join(dir, 'output');
  fs.writeFileSync(event, JSON.stringify({ pull_request: { number: 5, draft, title: 'CICD-01: x', body: '', changed_files: changedFiles, base: { sha: 'b'.repeat(40) } } }));
  const env = {
    PATH: process.env.PATH,
    PR_RULES_RETRY_MS: '1',
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_TOKEN: 'test-token-not-real',
    GITHUB_EVENT_PATH: event,
    GITHUB_OUTPUT: output,
    GITHUB_WORKSPACE: new URL('../../../', import.meta.url).pathname,
  };
  const code = await new Promise((resolve) => execFile(process.execPath, [INDEX, 'changes'], { env }, (err) => resolve(err?.code ?? 0)));
  server.close();
  const out = fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '';
  fs.rmSync(dir, { recursive: true, force: true });
  return { code, out };
}

const ALL = 'web=true\napi=true\nlocal-env=true\ninfra=true\ne2e=true\napi_integration=true\ne2e_specs=\ndeferred=false\n';

test('sec92: the files API failing runs every heavy job', async () => {
  for (const status of [500, 403, 404]) {
    const r = await changes({ status, changedFiles: 1 });
    assert.equal(r.out, ALL, String(status));
  }
});

test('sec92: a list shorter than changed_files (the 3000-file cap) runs every heavy job', async () => {
  const docs = [{ filename: 'docs/x.md', status: 'modified' }];
  assert.equal((await changes({ files: docs, changedFiles: 3001 })).out, ALL);
  assert.equal((await changes({ files: docs, changedFiles: 1 })).out, 'web=false\napi=false\nlocal-env=false\ninfra=false\ne2e=false\napi_integration=false\ne2e_specs=\ndeferred=false\n');
});

test('owner and lead 2026-12-17: a tools-only PR keeps `api` (its checks) and skips the integration shards; apps/api runs them', async () => {
  const tools = [{ filename: 'tools/screenshots/test/x.test.mjs', status: 'modified' }];
  assert.equal((await changes({ files: tools, changedFiles: 1 })).out, 'web=true\napi=true\nlocal-env=false\ninfra=false\ne2e=false\napi_integration=false\ne2e_specs=\ndeferred=false\n');
  const api = [{ filename: 'apps/api/src/main.ts', status: 'modified' }];
  assert.match((await changes({ files: api, changedFiles: 1 })).out, /\napi=true\n[\s\S]*\napi_integration=true\n/);
});

test('NFR-07 (owner 2026-12-12): a PR that changes the FIN-03 details screen gets e2e=true and the affected specs as a list', async () => {
  const f = [{ filename: 'apps/web/src/transactions/TransactionDetailPage.tsx', status: 'modified' }];
  const r = await changes({ files: f, changedFiles: 1 });
  assert.match(r.out, /\ne2e=true\napi_integration=false\ne2e_specs=e2e\/[^\n]*\be2e\/fin03e-edit-transaction\.spec\.ts\b[^\n]*\be2e\/flw41-merchants\.spec\.ts\b/);
  assert.doesNotMatch(r.out, /e2e_specs=\n/);
  // the shell (sign-in session): every spec (an empty list)
  const g = await changes({ files: [{ filename: 'apps/web/src/auth/session.ts', status: 'modified' }], changedFiles: 1 });
  assert.match(g.out, /\ne2e=true\napi_integration=false\ne2e_specs=\ndeferred=false\n$/);
});

// Owner 2026-12-21: heavy tests once per PR. Put off only while the event and the PR as it is now are both a draft.
test('owner 2026-12-21: a draft PR that needs heavy tests gets deferred=true; ready, a batch PR, docs or an error do not', async () => {
  const repo = { id: 1 };
  const live = (over = {}) => ({ draft: true, head: { ref: 'claude/x', repo }, base: { ref: 'main', repo }, ...over });
  const api = { files: [{ filename: 'apps/api/src/main.ts', status: 'modified' }], changedFiles: 1 };
  const deferred = async (o) => /\ndeferred=(\w+)\n$/.exec((await changes(o)).out)?.[1];
  assert.equal(await deferred({ ...api, draft: true, live: live() }), 'true');
  const r = await changes({ ...api, draft: true, live: live() });
  assert.match(r.out, /\napi_integration=true\n/); // what is needed stays said, apart from when it runs
  // the pipeline itself
  assert.equal(await deferred({ files: [{ filename: '.github/workflows/pr-checks.yml', status: 'modified' }], changedFiles: 1, draft: true, live: live() }), 'true');
  assert.equal(await deferred({ ...api, draft: false, live: live() }), 'false');
  // a re-run of the draft's run after the PR became ready
  assert.equal(await deferred({ ...api, draft: true, live: live({ draft: false }) }), 'false');
  // the group test PR of tools/lead/batch.mjs; the same branch name in a fork is an ordinary PR
  assert.equal(await deferred({ ...api, draft: true, live: live({ head: { ref: 'mq/batch-20261221-1', repo } }) }), 'false');
  assert.equal(await deferred({ ...api, draft: true, live: live({ head: { ref: 'mq/batch-20261221-1', repo: { id: 2 } } }) }), 'true');
  // nothing heavy to put off
  assert.equal(await deferred({ files: [{ filename: 'docs/x.md', status: 'modified' }], changedFiles: 1, draft: true, live: live() }), 'false');
  // fail closed: the PR or its files cannot be read
  assert.equal(await deferred({ ...api, draft: true, live: live(), liveStatus: 403 }), 'false');
  assert.equal(await deferred({ ...api, status: 500, draft: true, live: live() }), 'false');
});
