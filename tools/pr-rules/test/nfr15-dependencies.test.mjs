// NFR-15@PoC FR 22: dependencies are pinned by the committed lock file, the dependency audit in CI blocks the merge
// at High, and a new dependency needs a written justification in the PR description (read from the lock file and
// package.json diff). The audit's decision itself (High and Critical block, the allow-list path) is tested in
// tools/security-scan/test; here: that the pipeline runs it as a blocking gate, and the description rule.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { dependencyProblems, MIN_REASON, newDependencies, newFromLockPatch, newFromPackagePatch } from '../lib/dependencies.mjs';
import { checkDescription, sections } from '../lib/description.mjs';
import { jobNames, REQUIRED_WORKFLOWS } from '../lib/workflows.mjs';
import { BLOCKING_AUDIT_SEVERITIES, evaluateSca } from '../../security-scan/lib.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const INDEX = new URL('../index.mjs', import.meta.url).pathname;

// Fixtures: the diff GitHub returns for a PR that adds `left-pad` to apps/api.
const LOCK_ADD = [
  '@@ -40,6 +40,9 @@ importers:',
  "      '@fastify/busboy':",
  '        specifier: 3.2.4',
  '        version: 3.2.4',
  '+      left-pad:',
  '+        specifier: 1.3.0',
  '+        version: 1.3.0',
  '       pg:',
  '         specifier: 8.16.0',
  '@@ -900,6 +903,10 @@ packages:',
  '+  left-pad@1.3.0:',
  '+    resolution: {integrity: sha512-x}',
  '+    deprecated: use String.prototype.padStart()',
  '',
].join('\n');
const PKG_ADD = ['@@ -10,6 +10,7 @@', '   "dependencies": {', '     "@fastify/busboy": "3.2.4",', '+    "left-pad": "1.3.0",', '     "pg": "8.16.0"', '   },', ''].join('\n');

const files = (...list) => list.map(([filename, patch]) => ({ filename, status: 'modified', ...(patch === undefined ? {} : { patch }) }));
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
const check = (body, changed) => checkDescription({ title: 'NFR-15: x', body, ids: new Set(['NFR-15']), files: changed });
const REASON = '`left-pad` — pads the account number column of the CSV export; String.padStart does not cover the legacy width rule';

test('NFR-15@PoC FR 22: a PR body without a justification for a new dependency fails the description check', () => {
  const problems = check(BODY(), files(['apps/api/package.json', PKG_ADD], ['pnpm-lock.yaml', LOCK_ADD]));
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /adds dependencies without a justification \(NFR-15 FR 22\): `left-pad`/);
  assert.deepEqual(check(BODY(REASON), files(['apps/api/package.json', PKG_ADD], ['pnpm-lock.yaml', LOCK_ADD])), []);
});

test('NFR-15@PoC FR 22: the justification names the dependency and gives a reason; a bare name, another name or a stub does not count', () => {
  const changed = files(['pnpm-lock.yaml', LOCK_ADD]);
  for (const deps of ['- `left-pad`', '- `left-pad` — needed', '- left-pad — pads the account number column of the export', '- `left-pads` — pads the account number column of the export']) {
    assert.equal(check(BODY(deps), changed).length, 1, deps);
  }
  assert.equal(MIN_REASON, 20);
  assert.deepEqual(check(BODY('- `left-pad` — see docs/decisions/adr/ADR-0042-left-pad.md'), changed), []);
});

test('NFR-15@PoC FR 22: the rule reads the lock-file diff, not only package.json — a dependency added only in the lock file needs the line', () => {
  assert.deepEqual(newFromLockPatch(LOCK_ADD), ['left-pad']);
  assert.match(check(BODY(), files(['pnpm-lock.yaml', LOCK_ADD])).join('\n'), /`left-pad`/);
  // A transitive package (the `packages:` section) is not a direct dependency; only the importer entry is.
  assert.deepEqual(newFromLockPatch(LOCK_ADD.split('\n').slice(9).join('\n')), []);
});

test('NFR-15@PoC FR 22: a dependency added in package.json needs the line even when the lock-file diff does not show it', () => {
  assert.deepEqual(newFromPackagePatch(PKG_ADD), ['left-pad']);
  assert.match(check(BODY(), files(['apps/web/package.json', PKG_ADD])).join('\n'), /`left-pad`/);
  // A hunk that does not show its section: a version spec counts (fail closed), a script does not.
  assert.deepEqual(newFromPackagePatch('@@ -3,3 +3,4 @@\n     "zod": "4.0.0",\n+    "dayjs": "^1.11.0",\n+    "lint:x": "eslint .",\n'), ['dayjs']);
  // devDependencies and optional and peer dependencies count too; scripts and engines do not.
  assert.deepEqual(newFromPackagePatch('@@ -1,4 +1,5 @@\n   "devDependencies": {\n+    "tsx": "4.20.0"\n   },\n   "scripts": {\n+    "x": "1.0"\n   },\n'), ['tsx']);
});

test('NFR-15@PoC FR 22: a version change, a move between dependency kinds and a workspace package are not new dependencies', () => {
  const bump = ['@@ -1,4 +1,4 @@', '   "dependencies": {', '-    "pg": "8.16.0",', '+    "pg": "8.16.3",', '+    "@willowsum/i18n": "workspace:*",', '   },', ''].join('\n');
  const lockBump = ['@@ -1,6 +1,6 @@', '       pg:', '-        specifier: 8.16.0', '-        version: 8.16.0', '+        specifier: 8.16.3', '+        version: 8.16.3', "+      '@willowsum/i18n':", '+        specifier: workspace:*', '+        version: link:../../packages/i18n', ''].join('\n');
  const move = ['@@ -1,9 +1,9 @@', '     devDependencies:', '-      zod:', '-        specifier: 4.0.0', '-        version: 4.0.0', '     dependencies:', '+      zod:', '+        specifier: 4.0.0', '+        version: 4.0.0', ''].join('\n');
  assert.deepEqual(newDependencies(files(['apps/api/package.json', bump], ['pnpm-lock.yaml', lockBump], ['x/pnpm-lock.yaml', move])), { names: [], unread: [] });
  assert.deepEqual(check(BODY(), files(['apps/api/package.json', bump], ['pnpm-lock.yaml', lockBump])), []);
});

test('NFR-15@PoC FR 22: a lock file whose diff GitHub did not return fails closed until the section says what was added', () => {
  const changed = files(['pnpm-lock.yaml', undefined]);
  assert.match(check(BODY(), changed).join('\n'), /diff of pnpm-lock\.yaml is not available/);
  assert.deepEqual(check(BODY('none: lock file regenerated by pnpm 10.12 (no package added, see the package.json diff)'), changed), []);
  // Without the changed files (no API access) the rule is not applied, as the fingerprint rule.
  assert.deepEqual(dependencyProblems(undefined, sections(BODY())), []);
});

test('NFR-15@PoC FR 22: `local` reads the package.json and lock-file diff of the branch, as the CI job does', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-rules-nfr15-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  const pkg = (deps) => `${JSON.stringify({ name: '@willowsum/api', dependencies: deps }, null, 2)}\n`;
  const lock = (extra) => `lockfileVersion: '9.0'\n\nimporters:\n\n  apps/api:\n    dependencies:\n      pg:\n        specifier: 8.16.0\n        version: 8.16.0\n${extra}`;
  git('init', '-q', '-b', 'main');
  write('docs/requirements/nfr/NFR-15.md', '# NFR-15\n');
  write('apps/api/package.json', pkg({ pg: '8.16.0' }));
  write('pnpm-lock.yaml', lock(''));
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'work');
  write('apps/api/package.json', pkg({ 'left-pad': '1.3.0', pg: '8.16.0' }));
  write('pnpm-lock.yaml', lock('      left-pad:\n        specifier: 1.3.0\n        version: 1.3.0\n'));
  git('commit', '-q', '-am', 'work');
  const body = path.join(root, 'nfr15-body.md');
  const run = () => {
    try {
      return { code: 0, stdout: execFileSync(process.execPath, [INDEX, 'local', '--root', root, '--base', 'main', '--title', 'NFR-15: x', '--body-file', body], { encoding: 'utf8', env: { PATH: process.env.PATH } }) };
    } catch (e) {
      return { code: e.status, stdout: e.stdout };
    }
  };
  fs.writeFileSync(body, BODY());
  const bad = run();
  assert.equal(bad.code, 1, bad.stdout);
  assert.match(bad.stdout, /without a justification \(NFR-15 FR 22\): `left-pad`/);
  fs.writeFileSync(body, BODY(REASON));
  const ok = run();
  assert.doesNotMatch(ok.stdout, /NFR-15 FR 22/, ok.stdout);
  fs.rmSync(root, { recursive: true, force: true });
});

test('NFR-15@PoC FR 22: the template has the «New dependencies» section the rule reads', () => {
  assert.match(read('.github/pull_request_template.md'), /^## New dependencies$/m);
});

test('NFR-15@PoC FR 22: a new external service (a row added to docs/ops/integrations.md) needs a written justification too', () => {
  const row = ['@@ -30,3 +30,4 @@', '| Cloudflare | Обробник | DNS |', '+| Sentry | Обробник | Помилки |', ''].join('\n');
  const edit = ['@@ -30,3 +30,3 @@', '-| Cloudflare | Обробник | DNS |', '+| Cloudflare | Обробник | DNS і Turnstile |', ''].join('\n');
  const changed = (patch) => [{ filename: 'docs/ops/integrations.md', status: 'modified', patch }];
  assert.match(check(BODY(), changed(row)).join('\n'), /adds an external service without a justification \(NFR-15 FR 22\): Sentry/);
  assert.equal(check(BODY('- needed'), changed(row)).length, 1);
  assert.deepEqual(check(BODY('- Sentry — error reports without personal data, see ADR-0042'), changed(row)), []);
  assert.deepEqual(check(BODY(), changed(edit)), []);
  assert.match(check(BODY(), changed(undefined)).join('\n'), /external service/);
});

// --- the lock file ---

test('NFR-15@PoC FR 22: dependencies are pinned by the committed pnpm-lock.yaml; every package with dependencies is in the workspace it covers', () => {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
  assert.ok(tracked.includes('pnpm-lock.yaml'));
  assert.deepEqual(tracked.filter((f) => /(^|\/)(package-lock\.json|yarn\.lock|npm-shrinkwrap\.json)$/.test(f)), []);
  assert.doesNotMatch(read('.npmrc'), /^\s*(lockfile|frozen-lockfile|prefer-frozen-lockfile)\s*=\s*false/m);
  const globs = [...read('pnpm-workspace.yaml').matchAll(/^\s*-\s*"?([^"\n]+)"?\s*$/gm)].map((m) => m[1]);
  const inWorkspace = (dir) => dir === '' || globs.some((g) => (g.endsWith('/*') ? path.dirname(dir) === g.slice(0, -2) : dir === g));
  for (const f of tracked.filter((n) => /(^|\/)package\.json$/.test(n) && !n.includes('fixtures/'))) {
    const p = JSON.parse(read(f));
    const deps = Object.keys({ ...p.dependencies, ...p.devDependencies, ...p.optionalDependencies, ...p.peerDependencies });
    if (deps.length) assert.ok(inWorkspace(path.dirname(f) === '.' ? '' : path.dirname(f)), `${f} has dependencies outside the workspace lock file`);
  }
});

test('NFR-15@PoC FR 22: every CI install uses the lock file as it is (--frozen-lockfile), never a fresh resolution', () => {
  for (const name of fs.readdirSync(path.join(ROOT, '.github/workflows'))) {
    const text = read(`.github/workflows/${name}`);
    for (const m of text.matchAll(/\bpnpm (install|i|add|update|up)\b[^\n]*/g)) {
      assert.equal(m[1], 'install', `${name}: ${m[0]}`);
      assert.match(m[0], /--frozen-lockfile/, `${name}: ${m[0]}`);
    }
    assert.doesNotMatch(text, /\bnpm (install|i)\b(?! -g corepack)/, name);
  }
});

// --- the audit gate ---

const PR_WORKFLOWS = fs
  .readdirSync(path.join(ROOT, '.github/workflows'))
  .map((n) => `.github/workflows/${n}`)
  .filter((f) => /^on:\s*\n\s+pull_request:/m.test(read(f)) || /^on:\s*\[?[^\n]*\bpull_request\b/m.test(read(f)));

const securityJob = () => /^ {2}security:\n((?: {4,}.*\n|\s*\n)*)/m.exec(read('.github/workflows/pr-checks.yml'))?.[1] ?? '';

test('NFR-15@PoC FR 22: the dependency audit is a required check that blocks the merge — no condition, no continue-on-error, no ignored exit', () => {
  assert.ok(REQUIRED_WORKFLOWS.includes('.github/workflows/pr-checks.yml'));
  assert.ok(jobNames(read('.github/workflows/pr-checks.yml')).includes('security'));
  const job = securityJob();
  assert.match(job, /^\s+run: node tools\/security-scan\/index\.mjs sca\s*$/m);
  assert.doesNotMatch(job, /continue-on-error|\|\|\s*(true|:|exit 0)|^\s+if:|set \+e/m);
  assert.doesNotMatch(job, /needs:/);
  // The scanner's own exit decides; it does not swallow pnpm audit's result.
  const scanner = read('tools/security-scan/index.mjs');
  assert.match(scanner, /'audit', '--prod', '--json'/);
  assert.doesNotMatch(scanner, /--audit-level/);
});

test('NFR-15@PoC FR 22: the audit blocks at High, not only at Critical; Moderate is only reported; the allow-list is the one documented exception path', () => {
  assert.deepEqual([...BLOCKING_AUDIT_SEVERITIES].sort(), ['critical', 'high']);
  const advisory = (id, sev) => ({ github_advisory_id: id, module_name: 'pg', severity: sev, title: 't', url: 'u', findings: [{ version: '8.0.0', paths: ['.>pg'] }] });
  const report = { advisories: { 1: advisory('GHSA-aaaa-aaaa-aaaa', 'high'), 2: advisory('GHSA-bbbb-bbbb-bbbb', 'moderate') } };
  const r = evaluateSca(report, { sast: [], sca: [] });
  assert.deepEqual(r.blocking.map((f) => f.severity), ['high']);
  assert.deepEqual(r.reported.map((f) => f.severity), ['moderate']);
  const accepted = evaluateSca(report, { sast: [], sca: [{ advisory: 'GHSA-aaaa-aaaa-aaaa', package: 'pg', versions: ['8.0.0'] }] });
  assert.equal(accepted.blocking.length, 0);
  assert.match(read('tools/security-scan/README.md'), /allowlist\.json/);
});

test('NFR-15@PoC FR 22: job names are unique across the pull_request workflows, so the audit check cannot be shadowed', () => {
  assert.ok(PR_WORKFLOWS.includes('.github/workflows/pr-checks.yml'));
  const seen = new Map();
  for (const f of PR_WORKFLOWS) {
    for (const name of jobNames(read(f))) {
      assert.ok(!seen.has(name), `${name}: ${seen.get(name)} and ${f}`);
      seen.set(name, f);
    }
  }
});

test('NFR-15@PoC FR 22: the description check (with the dependency rule) runs on every push and every body edit', () => {
  const wf = read('.github/workflows/pr-description.yml');
  assert.match(wf, /types: \[opened, edited, reopened, synchronize, ready_for_review\]/);
  assert.match(wf, /run: node tools\/pr-rules\/index\.mjs description\s*$/m);
  assert.doesNotMatch(wf, /continue-on-error|\|\|\s*true/);
});
