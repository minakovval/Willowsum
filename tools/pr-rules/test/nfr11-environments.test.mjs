// Створено: 2026-12-03 · Оновлено: 2026-12-03
// NFR-11@poc (wave 2, row 151): environments, CI gates, review of sensitive changes, flags and releases, checked
// against the repository itself: the workflows, the package scripts, the path classification and the flag modules.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { evaluate } from '../lib/merge-ready.mjs';
import { classifyPaths, ownerApprovalNeeded } from '../lib/paths.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const WORKFLOWS = fs
  .readdirSync(path.join(ROOT, '.github/workflows'))
  .filter((n) => /\.ya?ml$/.test(n))
  .map((n) => `.github/workflows/${n}`);
const pkg = JSON.parse(read('package.json'));
const checks = read('.github/workflows/pr-checks.yml');
const INFRA_WORKFLOW = '.github/workflows/infra.yml';
const noComments = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

test('NFR-11@poc FR 1: local, CI and production are described by code in the repository; the local one starts with one command', () => {
  assert.equal(pkg.scripts['local:up'], 'node tools/local-env/index.mjs up');
  assert.ok(exists('infra/local/compose.yaml'), 'the local environment is a compose file');
  assert.ok(exists('tools/local-env/index.mjs'));
  assert.ok(exists('.github/workflows/pr-checks.yml'), 'CI is a workflow');
  assert.ok(exists('infra/start/kms.tf'), 'the production infrastructure around the manual server is code (Q-064 «в»)');
  // CI starts the same local environment by the same command and smoke-tests it.
  assert.match(checks, /run: node tools\/local-env\/index\.mjs up/);
  assert.match(checks, /run: node tools\/local-env\/index\.mjs smoke/);
});

test('NFR-11@poc FR 1: no staging and no restore-check environment in this release', () => {
  const infra = fs.readdirSync(path.join(ROOT, 'infra'));
  assert.deepEqual(infra.filter((n) => /staging|restore/i.test(n)), []);
  // release cloud C7a: the weekly drill is a workflow of the server's own check (a Run Command), not a second environment.
  for (const w of WORKFLOWS.filter((n) => !n.endsWith('/restore-drill.yml'))) assert.doesNotMatch(path.basename(w), /staging|restore/i, w);
  for (const w of WORKFLOWS) assert.doesNotMatch(noComments(read(w)), /environment:\s*['"]?staging/i, w);
});

test('NFR-11@beta FR 1: two environments, dev and production, each described by code and brought up by a script; no staging', () => {
  // dev: the local environment, one command, and CI brings it up the same way.
  assert.equal(pkg.scripts['local:up'], 'node tools/local-env/index.mjs up');
  assert.ok(exists('infra/local/compose.yaml'), 'dev is a compose file');
  assert.match(checks, /run: node tools\/local-env\/index\.mjs up/);
  // production: the cloud resources around the server and the server itself (base, application, delivery) are code.
  assert.ok(exists('infra/start/kms.tf'), 'the cloud resources are OpenTofu code');
  for (const f of ['setup.sh', 'compose.yaml', 'compose.app.yaml', 'deploy'])
    assert.ok(exists(`infra/server/${f}`), `the production server: infra/server/${f}`);
  // no staging: no folder, workflow or GitHub environment of that name.
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'infra')).filter((n) => /staging/i.test(n)), []);
  for (const w of WORKFLOWS) assert.doesNotMatch(noComments(read(w)), /staging/i, w);
});

// The GitHub environments of the cloud release (CICD-12@cloud FR 11, FR 12): `production` (infra.yml), `registry` (the
// image push) and `production-deploy` (the delivery). No staging, no other environment.
const CLOUD_ENVS = ['production', 'registry', 'production-deploy', 'restore-drill'];

test('NFR-11@poc FR 1: the workflows target only the cloud environments of CICD-12, registry from two workflows and each other one from one', () => {
  const where = {};
  for (const w of WORKFLOWS)
    for (const m of noComments(read(w)).matchAll(/^\s+environment:\s*['"]?([A-Za-z0-9_-]+)/gm)) {
      assert.ok(CLOUD_ENVS.includes(m[1]), `${w}: environment ${m[1]}`);
      (where[m[1]] ??= new Set()).add(path.basename(w));
    }
  assert.deepEqual(Object.fromEntries(Object.entries(where).map(([e, ws]) => [e, [...ws]])), {
    production: ['infra.yml'],
    registry: ['drill-image.yml', 'image-build.yml'],
    'production-deploy': ['delivery.yml'],
    'restore-drill': ['restore-drill.yml'],
  });
});

test('NFR-11@poc FR 2: a pull request runs unit, integration and end-to-end tests, types, lint, security scans and the untranslated-string check', () => {
  assert.match(checks, /^on:\n {2}pull_request:/m);
  for (const command of [
    'pnpm typecheck',
    'pnpm lint',
    'pnpm test',
    'pnpm --filter @willowsum/api test:integration',
    'pnpm test:e2e',
    'node tools/security-scan/index.mjs sast',
    'node tools/security-scan/index.mjs sca',
  ])
    assert.ok(checks.includes(command), `pr-checks.yml runs «${command}»`);
  assert.ok(exists('.github/workflows/secret-scan.yml'), 'secret scanning is a workflow of its own');
  // Untranslated strings: `pnpm lint` carries the rule that bans hard-coded interface text (NFR-09 FR 1, П-15).
  assert.match(read('eslint.config.js'), /NFR-09@PoC FR 1[^]*hard-coded strings/);
  assert.match(pkg.scripts.lint, /^eslint \./);
});

test('NFR-11@poc FR 2: the test jobs run on every merge candidate, not only on a main push', () => {
  // The heavy jobs are skipped only by the changed-paths decision; none is limited to a branch or a manual run.
  assert.doesNotMatch(noComments(checks), /^\s*workflow_dispatch:/m);
  assert.doesNotMatch(noComments(checks), /branches-ignore|paths-ignore/);
});

test('NFR-11@poc FR 4: a change to authentication, permissions, encryption, money or the data model is sensitive and needs the security reviewer', () => {
  const sample = {
    auth: 'apps/api/src/modules/identity/index.ts',
    permissions: 'apps/api/src/modules/access-scope/index.ts',
    encryption: 'apps/api/src/platform/adapters/kms/index.ts',
    money: 'apps/api/src/modules/ledger/index.ts',
    schema: 'apps/api/src/modules/accounts/adapters/db/migrations/0001_accounts.sql',
  };
  for (const [category, file] of Object.entries(sample)) {
    const c = classifyPaths([file]);
    assert.equal(c.sensitive, true, file);
    assert.ok(c.categories.includes(category), `${file} is «${category}»`);
  }
  assert.equal(classifyPaths(['docs/ops/README.md']).sensitive, false);
});

const HEAD = 'a'.repeat(40);
const OWNER = { login: 'owner' };
const run = (name) => ({ name, status: 'completed', conclusion: 'success' });
const review = (body) => ({ id: 1, commit_id: HEAD, body, submitted_at: '2026-12-01T10:00:00Z', state: 'COMMENTED', user: OWNER });
function world({ reviews, files }) {
  return async (args) => {
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) {
      return JSON.stringify({ additions: 10, deletions: 2, head: { sha: HEAD }, base: { repo: { owner: OWNER } }, labels: [], body: '', mergeable_state: 'clean', created_at: '2026-12-01T00:00:00Z' });
    }
    if (p.includes('/reviews')) return JSON.stringify([reviews]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: [run('web'), run('api')] }]);
    if (p.includes('/compare/')) return JSON.stringify({ files: [] });
    if (p.includes('/pulls/') && p.includes('/files')) return JSON.stringify([files.map((filename) => ({ filename, additions: 1, deletions: 0 }))]);
    if (p.includes('/comments')) return JSON.stringify([[]]);
    throw new Error(`unexpected ${p}`);
  };
}
const verdict = (over) => evaluate(7, { gh: world(over), sleep: async () => {} });

test('NFR-11@poc FR 4: a pull request without a review verdict on its head is not ready to merge', async () => {
  const r = await verdict({ reviews: [], files: ['apps/web/a.ts'] });
  assert.equal(r.ready, false);
  assert.equal(r.lines.at(-1), 'NOT READY');
});

test('NFR-11@poc FR 4: a sensitive change with only the ordinary verdict is not ready; with the security verdict it is', async () => {
  const files = ['apps/api/src/modules/access-scope/index.ts'];
  const plain = await verdict({ reviews: [review('Verdict: Ready')], files });
  assert.equal(plain.ready, false);
  const both = await verdict({ reviews: [review('Verdict: Ready\n\nSecurity verdict: Ready')], files });
  assert.equal(both.ready, true);
});

test('NFR-11@poc FR 4: the rules forbid a direct change of the main branch', () => {
  const rules = read('AGENTS.md');
  assert.match(rules, /Never push to `main`/);
  assert.match(rules, /Review in a \*\*different\*\* session/);
});

test('NFR-11@poc FR 5, FR 6: no workflow deploys or releases to an environment; production needs the owner', () => {
  for (const w of WORKFLOWS) {
    assert.doesNotMatch(path.basename(w), /deploy|release|apply|promote|production/i, w);
    const found = ownerApprovalNeeded([{ filename: w, content: read(w) }]);
    // The infrastructure workflow (release cloud C2) is the one that acts on production, and it is flagged for exactly
    // these reasons: the owner's approval is needed on every PR that touches it.
    if (w === INFRA_WORKFLOW) {
      assert.equal(found.required, true, `${w} must ask for the owner's approval`);
      continue;
    }
    // image-build.yml (release cloud C5c, CICD-12@cloud FR 11) pushes the API image to the cloud registry from its push job,
    // but only when the owner starts it by hand (workflow_dispatch only): that start is the approval (owner decision
    // 2026-12-19), so a PR that changes it needs none. With any automatic trigger it would need it for these reasons.
    // delivery.yml (release cloud C5c part 3, CICD-12@cloud FR 12) writes the delivery request (ADR-0016 variant (а)) from its deploy
    // job in `production-deploy`, by hand only (owner decision 2026-12-19 «Лише при запуску»): the same rule as image-build.
    // drill-image.yml (CICD-12@cloud FR 11, owner decision 2026-12-21 «Конвеєр, за вашою кнопкою»): its push job, the
    // same login, by hand only.
    if (['image-build.yml', 'drill-image.yml', 'delivery.yml'].includes(path.basename(w))) {
      assert.deepEqual(found, { required: false, reasons: [] }, w);
      const auto = ownerApprovalNeeded([{ filename: w, content: read(w).replace(/^on:\n {2}workflow_dispatch:\n/m, 'on:\n  push:\n  workflow_dispatch:\n') }]);
      // production-deploy also reads as a production environment: one more reason for delivery.yml.
      const env = path.basename(w) === 'delivery.yml' ? [`${w}: uses the production environment`] : [];
      assert.deepEqual(auto.reasons, [`${w}: requests an OIDC token (id-token: write)`, ...env, `${w}: uses a secret other than GITHUB_TOKEN`], w);
      continue;
    }
    // owner-answers-pr.yml (PRC-02, owner decision 2026-12-12) uses one narrow repo token to open a docs PR: only that reason
    // plan-status-sync.yml (PRC-02, owner decision 2026-12-15) sends the plan statuses the same way
    // restore-drill.yml (release cloud C7a part 2) starts one Run Command by a schedule: it is always flagged, a PR that changes it
    // needs the owner's approval on the PR.
    if (path.basename(w) === 'restore-drill.yml') {
      assert.equal(found.required, true, `${w} must ask for the owner's approval`);
      continue;
    }
    if (['owner-answers-pr.yml', 'plan-status-sync.yml'].includes(path.basename(w))) {
      assert.deepEqual(found.reasons, [`.github/workflows/${path.basename(w)}: uses a secret other than GITHUB_TOKEN`], w);
      continue;
    }
    assert.deepEqual(found.reasons, [], `${w} acts on the cloud or production`);
  }
  // A change that would deploy asks for the owner's approval on the pull request (AGENTS.md step 7).
  const deploy = ownerApprovalNeeded([{ filename: '.github/workflows/deploy.yml', content: 'on: push\njobs:\n  a:\n    steps:\n      - run: tofu apply' }]);
  assert.equal(deploy.required, true);
  assert.match(read('AGENTS.md'), /needs the owner's approval on the PR/);
});

test('NFR-11@poc FR 5: merging does not deploy — no workflow reacts to a push to main with an environment step', () => {
  for (const w of WORKFLOWS) {
    const text = noComments(read(w));
    if (!/^ {2}push:/m.test(text)) continue;
    // infra.yml: a push to main only plans (job `plan`, environment production); the `apply` job needs workflow_dispatch.
    if (w === INFRA_WORKFLOW) {
      assert.match(text, /apply:\n(?:.*\n)*?\s+if: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.apply/, 'apply never runs on a push');
      assert.doesNotMatch(text, /docker push|ssh |scp |terraform /, w);
      continue;
    }
    assert.doesNotMatch(text, /environment:|tofu |terraform |docker push|ssh |scp /, w);
  }
});

test('NFR-11@poc FR 9: releases follow the owner — no scheduled or weekly release job, no DORA metrics in this release', () => {
  for (const w of WORKFLOWS) {
    const text = noComments(read(w));
    // Owner, 2026-12-11 (PRC-02): the hourly progress dashboard passes the release plan as report input
    // (`--releases docs/plans/releases.md`). Only that exact option is exempt; any other release, deploy or dora word
    // in a scheduled workflow, option names and file paths included, is still a scheduled release.
    const steps = text.replace(/ --releases docs\/plans\/releases\.md(?=[\s\\]|$)/g, '');
    if (/^\s*schedule:/m.test(text)) assert.doesNotMatch(steps, /release|deploy|dora/i, `${w} has a scheduled release`);
    assert.doesNotMatch(text, /\bdora\b/i, w);
  }
});
