// Owner decision 2026-12-17 (option 2: PRs without server changes skip the server tests), narrowed by the lead the same
// day: only the integration shards of `api` are skipped; `api checks` keeps the rule of `api` (its tests scan web,
// tools and infra files). ci-paths.mjs `apiIntegrationNeeded` decides; these tests fail if the narrowing is removed
// (a web or tools PR runs the shards again) or overdone (a path the shards read skips them).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { apiIntegrationNeeded, jobsToRun } from '../lib/ci-paths.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const files = (...names) => names.map((filename) => ({ filename, status: 'modified' }));
const needed = (...names) => apiIntegrationNeeded(files(...names));

test('web-only, tools-only (#1897: tools/screenshots/test) and docs+web PRs keep `api` and skip the integration shards', () => {
  for (const f of [
    ['apps/web/src/App.tsx'],
    ['apps/web/src/transactions/TransactionDetailPage.tsx', 'apps/web/e2e/fin03e-edit-transaction.spec.ts'],
    ['tools/screenshots/test/capture.test.mjs'],
    ['tools/screenshots/lib/x.mjs', 'tools/req-check/index.mjs', 'tools/ui-guards/baseline.json'],
    ['apps/web/src/App.tsx', 'docs/requirements/bud/BUD-03.md', 'AGENTS.md'],
    ['packages/ui/src/styles/shell.css', 'packages/i18n/src/messages/uk.ts'],
    ['apps/web/public/favicon.svg'],
  ]) {
    assert.equal(jobsToRun(files(...f)).api, true, `api checks still run: ${f}`);
    assert.equal(needed(...f), false, f.join(', '));
  }
});

test('every path the shards read runs them: apps/api, its workspace dependencies, test guards, root config', () => {
  for (const f of [
    'apps/api/src/main.ts',
    'apps/api/vitest.integration.config.ts',
    'apps/api/test/e2e-support.ts',
    'packages/api-contract/openapi.json',
    'packages/domain-kernel/src/money.ts',
    'tools/synthetic/src/persona.ts',
    'tools/test-guards/no-network.mjs',
    'tools/test-guards/cluster-lock.mjs',
    'tools/ci-gates/integration-shards.mjs',
    'tools/ci-gates/parallel.mjs',
    'tools/local-env/lib/kms-key.mjs',
    'tsconfig.base.json',
    'eslint.config.js',
    '.prettierrc.json',
    'docs/requirements/arc/ARC-01.poc.md',
    'evaluator/login.spec.ts',
    'infra/local/compose.yaml',
    // The web dev server of local-dev.it.test.ts: vite.config.ts and what it imports, the page shell.
    'apps/web/vite.config.ts',
    'apps/web/security-headers.ts',
    'apps/web/build-info.ts',
    'apps/web/index.html',
    'apps/web/src/auth/captcha/config.ts',
    // Every manifest: each shard installs the workspace.
    'apps/web/package.json',
    'packages/ui/package.json',
    'packages/i18n/package.json',
    'tools/screenshots/package.json',
  ]) {
    assert.equal(needed(f), true, f);
    assert.equal(needed('apps/web/src/App.tsx', f), true, `with a web file: ${f}`);
  }
});

test('fail closed: the pipeline and toolchain, unknown or new paths, case tricks, renames, truncated or empty lists', () => {
  for (const f of ['.github/workflows/pr-checks.yml', 'tools/pr-rules/lib/ci-paths.mjs', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.nvmrc']) {
    assert.equal(needed(f), true, f);
  }
  for (const f of ['newdir/x.ts', 'packages/new-kernel/src/x.ts', 'apps/admin/src/x.ts', 'tools/new-tool/x.mjs', 'Apps/web/src/x.ts', 'apps/WEB/src/x.ts', 'apps/web/src2/x.ts', 'vite.workspace.ts']) {
    assert.equal(needed(f), true, f);
  }
  assert.equal(apiIntegrationNeeded([{ filename: 'apps/web/src/x.ts', previous_filename: 'apps/api/src/x.ts', status: 'renamed' }]), true);
  assert.equal(apiIntegrationNeeded(files('apps/web/src/App.tsx'), { truncated: true }), true);
  assert.equal(apiIntegrationNeeded(files('docs/x.md'), { truncated: true }), true);
  assert.equal(apiIntegrationNeeded([]), true);
  assert.equal(apiIntegrationNeeded(undefined), true);
});

test('never runs when `api` itself is skipped (docs only)', () => {
  assert.equal(jobsToRun(files('docs/ops/x.md', 'AGENTS.md')).api, false);
  assert.equal(needed('docs/ops/x.md', 'AGENTS.md'), false);
});

// Drift guard: a later import from the integration side into a skipped path would silently skip the shards that need it.
test('nothing the shards load imports a path that apiIntegrationNeeded skips', () => {
  const roots = ['apps/api', 'packages/api-contract', 'packages/domain-kernel', 'tools/synthetic', 'tools/test-guards', 'tools/local-env'];
  const walk = (dir) =>
    fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'fixtures' ? [] : walk(rel);
      return /\.(m?[jt]s)$/.test(e.name) && (!/\.test\.[mc]?[jt]s$/.test(e.name) || /\.it\.test\.ts$/.test(e.name)) ? [rel] : [];
    });
  const hits = [];
  let checked = 0;
  for (const file of roots.flatMap(walk)) {
    for (const m of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/["'`](\.{1,2}\/[^"'`\s]+)["'`]/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]));
      if (target.startsWith('..') || !fs.existsSync(path.join(ROOT, target))) continue;
      checked++;
      if (!needed(target)) hits.push(`${file} → ${target}`);
    }
  }
  assert.ok(checked > 500, `scanned ${checked} relative paths`);
  assert.deepEqual(hits, []);
});

test('the `changes` job passes `api_integration` on, and only the shard job reads it besides the gate', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/pr-checks.yml'), 'utf8');
  assert.match(wf, /^ {6}api_integration: \$\{\{ steps\.paths\.outputs\.api_integration \}\}$/m);
  const readers = [...wf.matchAll(/^ {2}([\w-]+):\n((?: {4,}.*\n|\s*\n)*)/gm)].filter((m) => /outputs\.api_integration/.test(m[2])).map((m) => m[1]);
  assert.deepEqual(readers, ['changes', 'api-integration', 'api']);
});
