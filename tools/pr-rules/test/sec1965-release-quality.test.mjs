// Створено: 2026-12-18
// ПРЛ-16 (security review #1965): `index.mjs description` wires `req-check --release <key>` into the release gate end
// to end, and fails closed when it cannot run. A local HTTP server stands in for api.github.com (127.0.0.1 only); the
// wave plan and the release card come from it (the base), the requirements from this checkout. The release key
// «zz-sec1965» is in neither docs/plans/releases.md nor a card of the tree, so `--release` cannot run here.
// Run: node --test tools/pr-rules
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const INDEX = new URL('../index.mjs', import.meta.url).pathname;
const b64 = (s) => JSON.stringify({ encoding: 'base64', content: Buffer.from(s).toString('base64') });
const CARD = ['# Реліз', '', '## Перед стартом', '', '| № | Пункт | Стан | Доказ |', '|---|---|---|---|',
  ...['так', 'так', 'так', 'так', 'так', 'так'].map((s, i) => `| ${i + 1} | Пункт ${i + 1} | ${s} | ${i === 2 ? '#7' : 'доказ'} |`), ''].join('\n');

async function describePr(body) {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    const u = decodeURIComponent(req.url.split('?')[0]);
    if (u === '/repos/o/r/pulls/5/files') return res.end(JSON.stringify([{ filename: 'apps/web/src/x.ts', status: 'modified', additions: 1, deletions: 0 }]));
    if (u === '/repos/o/r/pulls/7') return res.end('{"number":7,"merged_at":"2026-12-18T00:00:00Z"}');
    if (u === '/repos/o/r/contents/docs/plans/wave-99.md') return res.end(b64('# Хвиля 99: план PR (реліз zz-sec1965)\n'));
    if (u === '/repos/o/r/contents/docs/plans/release-zz-sec1965.md') return res.end(b64(CARD));
    return res.writeHead(404).end('{"message":"Not Found"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec1965-'));
  const event = path.join(dir, 'event.json');
  const pr = { number: 5, created_at: '2027-01-01T00:00:00Z', title: 'CICD-01: x', body, changed_files: 1, base: { sha: 'b'.repeat(40), ref: 'main' }, head: { repo: { full_name: 'o/r' } } };
  fs.writeFileSync(event, JSON.stringify({ pull_request: pr }));
  const env = { PATH: process.env.PATH, PR_RULES_RETRY_MS: '1', GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 'test-token-not-real', GITHUB_EVENT_PATH: event };
  const result = await new Promise((resolve) => execFile(process.execPath, [INDEX, 'description'], { env }, (err, stdout) => resolve({ code: err?.code ?? 0, stdout })));
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

test('ПРЛ-16 (security review #1965): `description` runs `req-check --release` for a row 3 «так» release and is red when it cannot run', async () => {
  const r = await describePr('Напрям: Планування\nРядок плану: wave-99.md №1\n');
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stdout, /^::error::Release zz-sec1965: `req-check --release zz-sec1965` cannot run/m);
});
