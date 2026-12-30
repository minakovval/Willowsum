// Lead decision 2026-11-12 (CI minutes): path filters skip heavy jobs on docs-only PRs; the required checks
// still report, and the always-run jobs never depend on the filter.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { PATH_FILTERED_JOBS, isDocsOnly, jobsToRun, outputLines } from '../lib/ci-paths.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const files = (...names) => names.map((filename) => ({ filename, status: 'modified' }));
const none = { web: false, api: false, 'local-env': false, infra: false, e2e: false };
const all = { web: true, api: true, 'local-env': true, infra: true, e2e: true };

test('docs, design, skills and root Markdown need no heavy job', () => {
  for (const f of ['docs/ops/integrations.md', 'design/canvas/x.json', '.claude/skills/pr-pipeline/SKILL.md', 'AGENTS.md', '.github/pull_request_template.md']) {
    assert.equal(isDocsOnly(f), true, f);
  }
  assert.deepEqual(jobsToRun(files('docs/requirements/bud/BUD-03.md', 'AGENTS.md')), none);
});

test('the module catalogue (ARC-01) and any code are not docs', () => {
  assert.equal(isDocsOnly('docs/requirements/arc/ARC-01.poc.md'), false);
  assert.equal(isDocsOnly('apps/api/src/modules/audit/README.md'), false);
  assert.deepEqual(jobsToRun(files('docs/requirements/arc/ARC-01.md')), { ...none, web: true, api: true });
  assert.deepEqual(jobsToRun(files('apps/web/src/App.tsx', 'docs/x.md')), { ...none, web: true, api: true, e2e: true });
});

test('narrow jobs run on their own paths', () => {
  assert.deepEqual(jobsToRun(files('infra/local/compose.yaml')), { ...all, e2e: false });
  assert.deepEqual(jobsToRun(files('tools/local-env/index.mjs')), { ...all, infra: false, e2e: false });
  assert.deepEqual(jobsToRun(files('tools/observability/definitions.mjs')), { ...all, 'local-env': false, e2e: false });
  assert.deepEqual(jobsToRun(files('infra/start/network.tf')), { ...all, 'local-env': false, e2e: false });
  // NFR-07@poc, owner 2026-12-07: app and package code does not run e2e in a PR (it runs on main, hourly, when app code changed: e2e-main.yml);
  // a change of the specs or their harness does.
  // NFR-08@ds, owner 2026-12-30: product code of apps/web/src and packages/ui/src runs the job for the accessibility spec.
  assert.deepEqual(jobsToRun(files('packages/ui/src/styles/shell.css')), { ...none, web: true, api: true, e2e: true });
  assert.deepEqual(jobsToRun(files('packages/i18n/src/index.ts')), { ...none, web: true, api: true });
  assert.deepEqual(jobsToRun(files('apps/web/e2e/playwright.config.ts')), { ...none, web: true, api: true, e2e: true });
  assert.deepEqual(jobsToRun(files('apps/web/e2e/auth.spec.ts')), { ...none, web: true, api: true, e2e: true });
  assert.deepEqual(jobsToRun(files('tools/req-check/index.mjs')), { ...none, web: true, api: true });
  // DS-02: a change of the brand source runs everything that reads it, and the always-run job checks the generated files.
  assert.deepEqual(jobsToRun(files('brand/brand.json')), { ...all, 'local-env': false, e2e: false });
  assert.match(read('.github/workflows/pr-checks.yml'), /^ {8}run: node tools\/brand\/index\.mjs --check$/m);
});

test('fail closed: pipeline, filter, toolchain, a renamed file, an empty or truncated list run every job', () => {
  for (const f of ['.github/workflows/pr-checks.yml', 'tools/pr-rules/lib/ci-paths.mjs', 'package.json', 'pnpm-lock.yaml', '.nvmrc']) {
    assert.deepEqual(jobsToRun(files(f)), all, f);
  }
  assert.deepEqual(jobsToRun([{ filename: 'docs/x.md', previous_filename: 'infra/start/x.tf', status: 'renamed' }]), { ...all, 'local-env': false, e2e: false });
  assert.deepEqual(jobsToRun([]), all);
  assert.deepEqual(jobsToRun(files('docs/x.md'), { truncated: true }), all);
  assert.equal(outputLines(none), 'web=false\napi=false\nlocal-env=false\ninfra=false\ne2e=false');
});

/** The text of one job (indented under `jobs:`). */
const jobBlock = (text, job) => new RegExp(`^ {2}${job}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(text)?.[1] ?? '';

test('pr-checks.yml: heavy jobs depend on `changes` and run unless it says false; the others always run', () => {
  const wf = read('.github/workflows/pr-checks.yml');
  assert.match(wf, /^concurrency:\n {2}group: pr-checks-\$\{\{ github\.event\.pull_request\.number \}\}-\$\{\{ github\.event\.pull_request\.draft && 'draft' \|\| 'ready' \}\}\n(?: {2}#.*\n)* {2}cancel-in-progress: \$\{\{ github\.event\.action != 'ready_for_review' \}\}$/m);
  for (const job of PATH_FILTERED_JOBS) {
    const block = jobBlock(wf, job);
    assert.match(block, /^ {4}needs: (changes|\[changes(, [\w-]+)+\])$/m, job);
    // !cancelled(): when `changes` fails its outputs are empty, and the job runs (fail closed).
    // `e2e` also waits on a draft PR (owner 2026-12-21, heavy-tests-once.test.mjs).
    const draft = job === 'e2e' ? " && needs\\.changes\\.outputs\\.deferred != 'true'" : '';
    assert.match(block, new RegExp(`^ {4}if: \\$\\{\\{ !cancelled\\(\\) && needs\\.changes\\.outputs\\.${job.replace('-', '_')} != 'false'${draft} \\}\\}$`, 'm'), job);
  }
  // The parts of `api` (checks and the integration shards) follow the same filter as `api` itself.
  const parts = jobBlock(wf, 'api-parts');
  assert.match(parts, /^ {4}needs: changes$/m);
  assert.match(parts, /^ {4}if: \$\{\{ !cancelled\(\) && needs\.changes\.outputs\.api != 'false' \}\}$/m);
  for (const job of ['requirements', 'secrets', 'security', 'changes']) assert.doesNotMatch(jobBlock(wf, job), /^ {4}(if|needs):/m, job);
  assert.match(jobBlock(wf, 'changes'), /run: node tools\/pr-rules\/index\.mjs changes/);
  assert.match(jobBlock(wf, 'changes'), /^ {4}outputs:\n {6}web: .*\n {6}api: .*\n {6}local_env: .*\n {6}infra: .*\n {6}e2e: /m);
});

test('pnpm store is cached with a pinned action keyed by the lockfile', () => {
  const wf = read('.github/workflows/pr-checks.yml');
  for (const job of ['web', 'api-parts']) {
    const block = jobBlock(wf, job);
    assert.match(block, /uses: actions\/cache@[0-9a-f]{40} # v\d+\.\d+\.\d+/, job);
    assert.match(block, /hashFiles\('pnpm-lock\.yaml'\)/, job);
  }
});

// Review #92 (review-pr, non-blocking 2): a heavy job that starts reading docs/, design/ or .claude/ would be
// skipped silently on a docs-only PR. Only the module catalogue (docs/requirements/arc/ARC-01*) may be read,
// and isDocsOnly treats it as code.
test('heavy jobs read nothing under docs/, design/ or .claude/ except the ARC-01 catalogue', () => {
  const ROOTS = ['apps', 'packages', 'infra', 'tools/infra-check', 'tools/local-env', 'tools/observability', 'tools/synthetic', 'tools/test-guards', 'tools/design'];
  const SKIP = new Set(['node_modules', 'dist', 'coverage', '.state', '.terraform']);
  const CODE = /\.(m?[jt]sx?|json|ya?ml|tf|sh)$/;
  // Every literal naming a root counts, a bare word included: the repo idiom
  // `join(dirname(fileURLToPath(import.meta.url)), "../../..", "docs")` has no slash next to the word and a nested call
  // before it. Fail closed: a bare word that is not a path is listed by file in the expected hits below.
  const LITERAL = /["'`](?:\.\.\/)*(docs|design|\.claude)(?:\/[^"'`]*)?["'`]/g;
  const literals = (text) => [...text.matchAll(LITERAL)];
  assert.deepEqual(
    literals('join(dirname(fileURLToPath(import.meta.url)), "../..", "docs"); readdirSync("design"); r(`../.claude/x`); q.get("docs/a")').map((m) => m[0]),
    ['"docs"', '"design"', '`../.claude/x`', '"docs/a"'],
  );
  const hits = [];
  const walk = (dir) => {
    if (!fs.existsSync(path.join(ROOT, dir))) return;
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) walk(rel);
      } else if (CODE.test(e.name)) {
        for (const m of literals(read(rel))) hits.push(`${rel}: ${m[0]}`);
      }
    }
  };
  ROOTS.forEach(walk);
  // Release ds, row B2: the `?design=` query parameter name (DESIGN_QUERY_PARAM), not the design/ folder.
  assert.deepEqual(hits.sort(), [
    'apps/api/src/platform/modules/catalogue.ts: "docs/requirements/arc"',
    'apps/web/public/theme-init.js: "design"',
    'packages/ui/src/tokens/design.test.ts: "design"',
    'packages/ui/src/tokens/design.ts: "design"',
  ]);
  assert.equal(isDocsOnly('docs/requirements/arc/ARC-01.md'), false);
});
