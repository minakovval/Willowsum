// Security review of PR #1033 (NFR-15@PoC FR 22): the dependency rule of the description check must not pass a
// new dependency without its justification line — whatever the formatting of package.json and pnpm-lock.yaml, the
// letter case of the name, or a file list the API truncated.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { dependencyProblems, newDependencies } from '../lib/dependencies.mjs';
import { checkDescription, sections } from '../lib/description.mjs';

const BODY = (deps = '') =>
  [
    '## Requirement',
    'docs/requirements/nfr/NFR-15.poc.md',
    '## Acceptance criteria covered',
    '| Criterion | Test |',
    '| --- | --- |',
    '| FR 22 | `tools/pr-rules/test/nfr15-dependencies.test.mjs` |',
    ...(deps ? ['## New dependencies', deps] : []),
    '## How it was tested',
    '- [x] `node --test tools/pr-rules`',
    'Вид роботи: робота',
    'SP: 2 (P10 100 · P50 200 · P90 400 рядків)',
    '## Sensitive areas touched',
    '- [x] Pipeline',
  ].join('\n');
const check = (changed, extra = {}) =>
  checkDescription({ title: 'NFR-15: x', body: BODY(), ids: new Set(['NFR-15']), files: changed, ...extra });
const mod = (filename, patch, more = {}) => ({ filename, status: 'modified', patch, ...more });

// Two shapes the patch parser misses, both accepted by pnpm install --frozen-lockfile unchanged (pnpm-lock.yaml and
// tools/ are in .prettierignore): (a) a canonical package.json hunk that starts inside `dependencies` (the section
// line is outside the context) with a dist-tag or git spec, plus a lock key in double quotes; (b) the workspace
// package tools/synthetic with a one-line dependency object, plus a flow-style lock entry.
const PKG_MID = ['@@ -14,6 +14,7 @@', '     "pino": "9.7.0",', '+    "evil-pkg": "beta",', '     "zod": "4.0.0"', '   },', ''].join('\n');
const LOCK_QUOTED = ['@@ -10,6 +10,9 @@ importers:', '         version: 9.7.0', '+      "evil-pkg":', '+        specifier: beta', '+        version: 1.0.0', '       zod:', ''].join('\n');
const PKG_INLINE = ['@@ -3,5 +3,6 @@', '   "type": "module",', '+  "optionalDependencies": { "evil-pkg": "1.0.0" },', '   "scripts": {', ''].join('\n');
const LOCK_FLOW = ['@@ -10,6 +10,7 @@ importers:', '     dependencies:', '+      "evil-pkg": {specifier: 1.0.0, version: 1.0.0}', '       pg:', ''].join('\n');
const PKG_HEAD = `${JSON.stringify({ name: '@willowsum/api', type: 'module', optionalDependencies: { 'evil-pkg': '1.0.0' }, dependencies: { pg: '8.16.0' } }, null, 2)}\n`;
const PKG_BASE = `${JSON.stringify({ name: '@willowsum/api', type: 'module', dependencies: { pg: '8.16.0' } }, null, 2)}\n`;

// The manifests' full text (head and base) is what the fix reads; the patch alone cannot show the structure.
const manifest = (head, base) => ({ headContent: head, baseContent: base });

test('sec1033: a dependency the patch parser cannot place (section outside the hunk, non-numeric spec, quoted lock key) needs the line', () => {
  const head = PKG_HEAD.replace('"1.0.0"', '"beta"');
  const changed = [mod('apps/api/package.json', PKG_MID, manifest(head, PKG_BASE)), mod('pnpm-lock.yaml', LOCK_QUOTED)];
  assert.deepEqual(newDependencies(changed).names, ['evil-pkg']);
  assert.match(check(changed).join('\n'), /without a justification \(NFR-15 FR 22\): `evil-pkg`/);
});

test('sec1033: a one-line dependency object in a Prettier-ignored workspace package plus a flow-style lock entry needs the line', () => {
  const changed = [mod('tools/synthetic/package.json', PKG_INLINE, manifest(PKG_HEAD, PKG_BASE)), mod('pnpm-lock.yaml', LOCK_FLOW)];
  assert.deepEqual(newDependencies(changed).names, ['evil-pkg']);
  assert.match(check(changed).join('\n'), /without a justification \(NFR-15 FR 22\): `evil-pkg`/);
});

test('sec1033: a legacy package name with capital letters (npm allows them for old packages) needs the line', () => {
  const pkg = ['@@ -1,4 +1,5 @@', '   "dependencies": {', '+    "JSONStream": "1.3.5",', '     "pg": "8.16.0"', '   },', ''].join('\n');
  const lock = ['@@ -1,4 +1,7 @@ importers:', '     dependencies:', '+      JSONStream:', '+        specifier: 1.3.5', '+        version: 1.3.5', ''].join('\n');
  assert.deepEqual(newDependencies([mod('apps/api/package.json', pkg)]).names, ['JSONStream']);
  assert.deepEqual(newDependencies([mod('pnpm-lock.yaml', lock)]).names, ['JSONStream']);
});

test('sec1033: a changed-file list the API truncated (3000 files at most) fails closed like an unread diff', () => {
  const docs = Array.from({ length: 3 }, (_, i) => ({ filename: `docs/x${i}.md`, status: 'added', patch: '+x' }));
  assert.match(check(docs, { filesTruncated: true }).join('\n'), /NFR-15 FR 22/);
  assert.deepEqual(dependencyProblems(docs, sections(BODY('none: only documentation changed, no manifest')), { truncated: true }), []);
  assert.deepEqual(check(docs, { filesTruncated: false }), []);
});

test('sec1033: a manifest that does not parse fails closed', () => {
  const changed = [mod('apps/api/package.json', PKG_INLINE, manifest('{ not json', PKG_BASE))];
  assert.match(check(changed).join('\n'), /not available/);
});

test('sec1033: a manifest key is shown with npm characters only (no Markdown or workflow command reaches the summary)', () => {
  const head = JSON.stringify({ dependencies: { '![x](https://example.invalid/a)\n::error::y': '1.0.0' } });
  const [problem] = check([mod('apps/api/package.json', '', manifest(head, '{}'))]);
  assert.ok(problem.includes('`??x??https?//example.invalid/a????error??y`'), problem);
  assert.doesNotMatch(problem, /::|\n|\]\(/);
});

test('sec1033: the manifests decide — a version change or a move between kinds is still not new', () => {
  const base = JSON.stringify({ dependencies: { pg: '8.16.0' }, devDependencies: { zod: '4.0.0' } });
  const head = JSON.stringify({ dependencies: { pg: '8.16.3', zod: '4.0.0', '@willowsum/i18n': 'workspace:*' } });
  assert.deepEqual(newDependencies([mod('apps/api/package.json', '', manifest(head, base))]).names, []);
  assert.deepEqual(newDependencies([{ filename: 'packages/x/package.json', status: 'added', patch: '', ...manifest(head, null) }]).names, ['pg', 'zod']);
});

// --- `description` end to end, against a local stand-in for api.github.com (127.0.0.1 only) ---

const INDEX = new URL('../index.mjs', import.meta.url).pathname;
const ROOT = new URL('../../../', import.meta.url).pathname;

async function describe(files, route, pr) {
  const server = http.createServer((req, res) => {
    const r = req.url.startsWith('/repos/o/r/pulls/5/files') ? { body: files } : route(req.url);
    res.setHeader('content-type', 'application/json');
    if (!r) return res.writeHead(404).end('{"message":"Not Found"}');
    res.writeHead(200).end(JSON.stringify(r.body));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-rules-sec1033-'));
  const event = path.join(dir, 'event.json');
  fs.writeFileSync(event, JSON.stringify({ pull_request: { number: 5, title: 'NFR-15: x', body: BODY(), base: { sha: 'b'.repeat(40) }, head: { repo: { full_name: 'o/r' } }, ...pr } }));
  const env = { PATH: process.env.PATH, PR_RULES_RETRY_MS: '1', GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 'test-token-not-real', GITHUB_EVENT_PATH: event };
  const result = await new Promise((resolve) => {
    execFile(process.execPath, [INDEX, 'description'], { env }, (err, stdout) => resolve({ code: err?.code ?? 0, stdout }));
  });
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

test('sec1033: `description` fails closed when GitHub lists fewer files than the PR has', async () => {
  const files = [{ filename: 'docs/x.md', status: 'modified', patch: '+x' }];
  const r = await describe(files, () => undefined, { changed_files: 3001 });
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stdout, /file list is truncated.*NFR-15 FR 22/);
});

test('sec1033: `description` reads the checked-out package.json against the base commit, whatever the patch shows', async () => {
  const head = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/api/package.json'), 'utf8'));
  const [dep] = Object.keys(head.dependencies).filter((n) => !String(head.dependencies[n]).startsWith('workspace:'));
  const base = { ...head, dependencies: { ...head.dependencies } };
  delete base.dependencies[dep];
  const files = [{ filename: 'apps/api/package.json', status: 'modified', patch: '@@ -1 +1 @@\n-x\n+y\n' }];
  const route = (url) =>
    url.startsWith('/repos/o/r/contents/apps/api/package.json?ref=bbbb')
      ? { body: { encoding: 'base64', content: Buffer.from(JSON.stringify(base)).toString('base64') } }
      : undefined;
  const r = await describe(files, route, { changed_files: 1 });
  assert.equal(r.code, 1, r.stdout);
  assert.ok(r.stdout.includes(`without a justification (NFR-15 FR 22): \`${dep}\``), r.stdout);
  // The base answer missing (other than a 404 for a new file) fails closed.
  const broken = await describe(files, (url) => (url.includes('/contents/') ? { body: { encoding: 'none' } } : undefined), { changed_files: 1 });
  assert.match(broken.stdout, /diff of apps\/api\/package\.json is not available/);
});
