// CICD-02@poc: the PR pipeline checks and their thresholds, held by tests on .github/workflows/pr-checks.yml and
// on the test sources, so a check cannot be dropped, made non-blocking or silently skipped. Items the pipeline file
// cannot show (coverage numbers, the 15-minute duration) are listed in the PR body, not tested here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const wf = read('.github/workflows/pr-checks.yml');
const job = (name) => new RegExp(`^ {2}${name}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(wf)?.[1] ?? '';

function* walk(dir) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) yield* walk(rel);
    else yield rel;
  }
}

test('CICD-02@poc FR 1: a red check blocks the merge: no job is allowed to fail, and the api gate job fails unless every part passed', () => {
  assert.doesNotMatch(wf, /continue-on-error:\s*true/);
  assert.match(job('api'), /test "\$PARTS" = "success"/);
  assert.match(job('api'), /needs: \[changes, api-parts, api-integration\]/);
  assert.match(job('api'), /test "\$INTEGRATION" = "success"/);
  for (const name of ['requirements', 'secrets', 'security', 'changes']) assert.ok(job(name).length > 0, name);
});

test('CICD-02@poc FR 1: the always-run jobs (requirements, secrets, security) do not depend on the path filter', () => {
  for (const name of ['requirements', 'secrets', 'security']) assert.doesNotMatch(job(name), /needs\.changes\.outputs/, name);
});

test('CICD-02@poc FR 2: no test is disabled to get a green status: no unconditional skip, only, todo or xit in the test sources', () => {
  const bad = [];
  for (const dir of ['apps', 'packages', 'tools']) {
    for (const rel of walk(dir)) {
      if (!/\.(test|spec)\.(ts|tsx|mjs|js)$/.test(rel) || rel.endsWith('cicd02-pipeline.test.mjs') || rel.endsWith('reviewer-patches.test.mjs')) continue; // the latter holds diffs of tests as fixtures
      const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n');
      lines.forEach((l, i) => {
        if (/^\s*\/\//.test(l)) return;
        if (/\b(it|test|describe)\.(only|todo|fixme)\(/.test(l) || /\b(it|test|describe)\.skip\(\s*['"`]/.test(l) || /^\s*x(it|describe|test)\(/.test(l)) bad.push(`${rel}:${i + 1}`);
      });
    }
  }
  assert.deepEqual(bad, []);
});

test('CICD-02@poc FR 2: the pipeline does not mask a failing test step with «|| true»', () => {
  for (const name of ['web', 'api-parts', 'api-integration', 'e2e', 'requirements', 'security', 'local-env', 'infra']) {
    const runs = [...job(name).matchAll(/^\s+(?:- )?run: (.+)$/gm)].map((m) => m[1]);
    for (const r of runs) assert.doesNotMatch(r, /(?:test|typecheck|lint|audit|check)[^|]*\|\| true/, `${name}: ${r}`);
  }
});

test('CICD-02@poc FR 3: types, linter and formatting run in the web job and the lint script holds both eslint and prettier', () => {
  const web = job('web');
  assert.match(web, /- run: pnpm typecheck/);
  assert.match(web, /- run: pnpm lint/);
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.match(scripts.lint, /eslint \./);
  assert.match(scripts.lint, /prettier --check \./);
  assert.match(scripts.typecheck, /pnpm -r run typecheck/);
});

test('CICD-02@poc FR 4: module boundaries and forbidden imports are checked by a script that the api job runs', () => {
  assert.match(job('api-parts'), /pnpm --filter @willowsum\/api check:modules/);
  assert.ok(fs.existsSync(path.join(ROOT, 'apps/api/scripts/check-modules.ts')));
  assert.match(JSON.parse(read('apps/api/package.json')).scripts['check:modules'], /check-modules/);
});

test('CICD-02@poc FR 7: integration tests run on a real PostgreSQL 17, in shards, and the gate waits for all of them', () => {
  const shards = job('api-integration');
  assert.match(shards, /image: postgres:17\.\d+/);
  assert.match(shards, /^ {8}run: node tools\/ci-gates\/integration-shards\.mjs$/m); // its tasks: ci-parallel.test.mjs
  assert.match(job('api'), /^ {10}INTEGRATION: \$\{\{ needs\.api-integration\.result \}\}$/m);
});

test('CICD-02@poc FR 8: the contract is checked and compared with main: both steps are in the api job', () => {
  const parts = job('api-parts');
  assert.match(parts, /pnpm contract:check/);
  assert.match(parts, /contract:compat "\$GITHUB_WORKSPACE\/\.base\/packages\/api-contract\/openapi\.json"/);
});

test('CICD-02@poc FR 9: migrations are checked in the api job', () => {
  assert.match(job('api-parts'), /pnpm --filter @willowsum\/api check:migrations/);
});

test('CICD-02@poc FR 10: e2e tests of the web app run in the e2e job, in Chromium at 1280 px; there is no admin panel job in PoC', () => {
  const e2e = job('e2e');
  assert.match(e2e, /pnpm test:e2e/);
  assert.match(e2e, /1280 px/);
  assert.match(e2e, /playwright install --only-shell chromium/);
  assert.doesNotMatch(wf, /apps\/admin/);
  const specs = [...walk('apps/web/e2e')].filter((f) => f.endsWith('.spec.ts'));
  assert.ok(specs.length > 0);
  assert.ok(specs.some((f) => /width: 1280/.test(read(f))));
});

test('CICD-02@poc FR 12: static security analysis blocks on High and Critical findings', () => {
  const sec = job('security');
  assert.match(sec, /- name: SAST — Semgrep, High and Critical block\n\s+run: node tools\/security-scan\/index\.mjs sast/);
  assert.match(read('tools/security-scan/index.mjs'), /Exit 1 on any High or Critical finding/);
});

test('CICD-02@poc FR 13: secrets are scanned on every PR (the whole PR history) and weekly over the full history', () => {
  const s = job('secrets');
  assert.match(s, /gitleaks\/gitleaks-action@[0-9a-f]{40}/);
  assert.match(s, /fetch-depth: 0/);
  const weekly = read('.github/workflows/secret-scan.yml');
  assert.match(weekly, /cron: "[^"]+"/);
});

test('CICD-02@poc FR 14: vulnerabilities of production dependencies block on High and Critical', () => {
  assert.match(job('security'), /- name: SCA — pnpm audit, High and Critical in production dependencies block, dev-only ones warn\n\s+run: node tools\/security-scan\/index\.mjs sca/);
});

test('CICD-02@poc FR 15: every job has a time limit, and the web job (types, lint, unit, build) stays within 15 minutes', () => {
  const jobs = [...wf.matchAll(/^ {2}([a-z0-9-]+):\n((?: {4,}.*\n|\s*\n)*)/gm)];
  assert.ok(jobs.length >= 10);
  for (const [, name, body] of jobs) assert.match(body, /^ {4}timeout-minutes: \d+/m, name);
  const web = Number(/^ {4}timeout-minutes: (\d+)/m.exec(job('web'))[1]);
  assert.ok(web <= 15);
});
