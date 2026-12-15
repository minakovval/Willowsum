import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { jobNames, REQUIRED_WORKFLOWS } from '../lib/workflows.mjs';

// CICD-12@PoC FR 6 and FR 7 on the committed workflows (structure only; synthetic, nothing is run).
const root = new URL('../../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8').replace(/\r\n/g, '\n');
const workflows = fs
  .readdirSync(new URL('.github/workflows/', root))
  .filter((n) => n.endsWith('.yml'))
  .map((n) => ({ name: n, text: read(`.github/workflows/${n}`) }));
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const jobBlock = (text, key) => {
  const m = text.match(new RegExp(`^  ${key}:\\n((?:    .*\\n|\\s*\\n)*)`, 'm'));
  assert.ok(m, `job ${key} is missing`);
  return m[1];
};

test('CICD-12@PoC FR 7, NFR-01@PoC AC1: the PR workflow has a gitleaks job over the full history of the PR, pinned by commit', () => {
  const pr = read('.github/workflows/pr-checks.yml');
  assert.match(code(pr), /^on:\n(?:.*\n)*?  pull_request:/m);
  const job = jobBlock(pr, 'secrets');
  assert.match(job, /uses: gitleaks\/gitleaks-action@[0-9a-f]{40}\b/);
  assert.match(job, /fetch-depth: 0/);
  assert.match(job, /pull-requests: read/);
  assert.doesNotMatch(code(job), /continue-on-error|\|\| true/);
});

test('CICD-12@PoC FR 7: a red `secrets` job blocks the PR — it is a required check of the PR workflow', () => {
  assert.ok(REQUIRED_WORKFLOWS.includes('.github/workflows/pr-checks.yml'));
  assert.ok(jobNames(read('.github/workflows/pr-checks.yml')).includes('secrets'));
  assert.doesNotMatch(code(jobBlock(read('.github/workflows/pr-checks.yml'), 'secrets')), /\bif:/);
});

test('CICD-12@PoC FR 7: the whole history is scanned weekly by a separate scheduled workflow that fails on a finding', () => {
  const weekly = read('.github/workflows/secret-scan.yml');
  assert.match(code(weekly), /schedule:\n\s+- cron: "[^"]+ \* \* [0-9]"/);
  assert.match(weekly, /fetch-depth: 0/);
  assert.match(weekly, /uses: gitleaks\/gitleaks-action@[0-9a-f]{40}\b/);
  assert.doesNotMatch(code(weekly), /continue-on-error|\|\| true/);
});

test('CICD-12@PoC FR 7: a scanner exception is never silent — every .gitleaksignore fingerprint follows a comment saying why', () => {
  const lines = read('.gitleaksignore').split('\n');
  let explained = false;
  let seen = 0;
  for (const line of lines) {
    if (line.startsWith('#')) explained = true;
    else if (line.trim() === '') explained = false;
    else {
      seen++;
      assert.ok(explained, `no comment before: ${line}`);
      assert.match(line, /^[0-9a-f]{40}:[^:]+:[a-z0-9-]+:\d+$/, 'a fingerprint is commit:file:rule:line');
    }
  }
  assert.ok(seen > 0);
});

// The one workflow of the MVP release (CICD-07 FR1, CICD-12, release cloud C2) that reaches the cloud: only in the
// environment `production` (owner approval), with exactly the two narrow secrets (Q-066 a'). Anything else stays closed.
const INFRA = 'infra.yml';
const INFRA_SECRETS = ['OCI_EXCHANGE_CLIENT_SECRET', 'OCI_STATE_SECRET_KEY'];

// The owner-answers PR workflow (PRC-02, owner decision 2026-12-12) reads one fine-grained, single-repo token (contents and
// pull-requests write) to open the register PR so that the required checks run; absent, it creates nothing.
const PR_WORKFLOW = 'owner-answers-pr.yml';
// plan-status-sync.yml (PRC-02, owner decision 2026-12-15) sends the plan statuses the same way, with the same token.
const PR_WORKFLOWS = [PR_WORKFLOW, 'plan-status-sync.yml'];

test('CICD-12@PoC FR 6: no workflow reads a secret other than the run token, so no provider or production key reaches CI', () => {
  for (const { name, text } of workflows) {
    const used = [...code(text).matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]).filter((s) => s !== 'GITHUB_TOKEN');
    if (name === INFRA) {
      assert.deepEqual([...new Set(used)].sort(), INFRA_SECRETS, `${name}: exactly the two narrow secrets of the environment`);
      continue;
    }
    if (PR_WORKFLOWS.includes(name)) {
      assert.deepEqual([...new Set(used)], ['OWNER_ANSWERS_PR_TOKEN'], `${name}: only the one narrow PR token`);
      continue;
    }
    assert.deepEqual(used, [], `${name} reads a repository secret`);
  }
});

test('CICD-12@PoC FR 6: PoC has no production deploy in the pipeline — no environment, OIDC token or cloud login in any workflow', () => {
  for (const { name, text } of workflows) {
    const c = code(text);
    if (name === INFRA) {
      const envs = [...c.matchAll(/^\s+environment:\s*(\S+)/gm)].map((m) => m[1]);
      assert.ok(envs.length > 0 && envs.every((e) => e === 'production'), `${name}: every environment is production`);
      continue;
    }
    assert.doesNotMatch(c, /^\s+environment:/m, `${name} targets an environment`);
    assert.doesNotMatch(c, /id-token:\s*write/, `${name} asks for an OIDC token`);
    assert.doesNotMatch(c, /\b(tofu|terraform) apply\b|oci-cli|aws-actions|google-github-actions\/auth/, `${name} acts on a cloud`);
  }
});

test('CICD-12@PoC FR 6: a workflow that a fork or a comment can steer does not run with secrets — no pull_request_target, no write-all', () => {
  for (const { name, text } of workflows) {
    const c = code(text);
    assert.doesNotMatch(c, /pull_request_target/, `${name} uses pull_request_target`);
    assert.doesNotMatch(c, /permissions:\s*write-all/, `${name} grants write-all`);
  }
});

test('CICD-12@PoC FR 6: the check catches a violation (not hollow)', () => {
  const bad = 'steps:\n  - env:\n      K: ${{ secrets.PROVIDER_SANDBOX_KEY }}\n';
  assert.deepEqual([...code(bad).matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]), ['PROVIDER_SANDBOX_KEY']);
});

test('CICD-12@PoC FR 6 (security review #1676): the owner-answers PR token reaches only the push step, through env', () => {
  for (const wf of PR_WORKFLOWS) {
  const { text } = workflows.find((w) => w.name === wf);
  const src = code(text);
  assert.doesNotMatch(src, /pull_request_target|workflow_run/u, 'no trigger that runs with a foreign ref');
  assert.match(src, /persist-credentials: false/u);
  const steps = src.split(/\n {6}- /u);
  const reads = steps.filter((s) => /secrets\.OWNER_ANSWERS_PR_TOKEN/u.test(s));
  assert.equal(reads.length, 2, 'the job-level presence gate and one step');
  assert.match(reads[0], /HAS_PR_TOKEN: \$\{\{ secrets\.OWNER_ANSWERS_PR_TOKEN != '' \}\}/u, 'the job env only tests presence');
  assert.match(reads[1], /^name: Push the branch and open or update the PR\n/u);
  for (const s of steps) {
    const run = s.split(/\n\s+run: \|?\n?/u)[1] ?? '';
    assert.doesNotMatch(run, /\$\{\{/u, `no expression inside run: ${s.split('\n')[0]}`);
  }
  }
});

test('CICD-12@PoC FR 6 (review #1676): the owner-answers and plan-status PR jobs run only from main', () => {
  for (const wf of PR_WORKFLOWS) {
    const { text } = workflows.find((w) => w.name === wf);
    assert.match(code(text), /^ {4}if: github\.ref == 'refs\/heads\/main'/mu, wf);
  }
});
