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

async function changes({ status = 200, files, changedFiles }) {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/repos/o/r/pulls/5/files')) return res.writeHead(status).end(JSON.stringify(status === 200 ? files : { message: 'boom' }));
    return res.writeHead(404).end('{"message":"Not Found"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec92-'));
  const event = path.join(dir, 'event.json');
  const output = path.join(dir, 'output');
  fs.writeFileSync(event, JSON.stringify({ pull_request: { number: 5, title: 'CICD-01: x', body: '', changed_files: changedFiles, base: { sha: 'b'.repeat(40) } } }));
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

const ALL = 'web=true\napi=true\nlocal-env=true\ninfra=true\ne2e=true\napi_integration=true\ne2e_specs=\n';

test('sec92: the files API failing runs every heavy job', async () => {
  for (const status of [500, 403, 404]) {
    const r = await changes({ status, changedFiles: 1 });
    assert.equal(r.out, ALL, String(status));
  }
});

test('sec92: a list shorter than changed_files (the 3000-file cap) runs every heavy job', async () => {
  const docs = [{ filename: 'docs/x.md', status: 'modified' }];
  assert.equal((await changes({ files: docs, changedFiles: 3001 })).out, ALL);
  assert.equal((await changes({ files: docs, changedFiles: 1 })).out, 'web=false\napi=false\nlocal-env=false\ninfra=false\ne2e=false\napi_integration=false\ne2e_specs=\n');
});

test('owner and lead 2026-12-17: a tools-only PR keeps `api` (its checks) and skips the integration shards; apps/api runs them', async () => {
  const tools = [{ filename: 'tools/screenshots/test/x.test.mjs', status: 'modified' }];
  assert.equal((await changes({ files: tools, changedFiles: 1 })).out, 'web=true\napi=true\nlocal-env=false\ninfra=false\ne2e=false\napi_integration=false\ne2e_specs=\n');
  const api = [{ filename: 'apps/api/src/main.ts', status: 'modified' }];
  assert.match((await changes({ files: api, changedFiles: 1 })).out, /\napi=true\n[\s\S]*\napi_integration=true\n/);
});

test('NFR-07 (owner 2026-12-12): a PR that changes the FIN-03 details screen gets e2e=true and the affected specs as a list', async () => {
  const f = [{ filename: 'apps/web/src/transactions/TransactionDetailPage.tsx', status: 'modified' }];
  const r = await changes({ files: f, changedFiles: 1 });
  assert.match(r.out, /\ne2e=true\napi_integration=false\ne2e_specs=e2e\/[^\n]*\be2e\/fin03e-edit-transaction\.spec\.ts\b[^\n]*\be2e\/flw41-merchants\.spec\.ts\b/);
  assert.doesNotMatch(r.out, /e2e_specs=\n/);
  // the shell: every spec (an empty list)
  const g = await changes({ files: [{ filename: 'apps/web/src/App.tsx', status: 'modified' }], changedFiles: 1 });
  assert.match(g.out, /\ne2e=true\napi_integration=false\ne2e_specs=\n$/);
});
