import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { jobNames, REQUIRED_WORKFLOWS } from '../lib/workflows.mjs';

// CICD-12@poc FR 6 and FR 7 on the committed workflows (structure only; synthetic, nothing is run).
const root = new URL('../../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8').replace(/\r\n/g, '\n');
const workflows = fs
  .readdirSync(new URL('.github/workflows/', root))
  .filter((n) => n.endsWith('.yml'))
  .map((n) => ({ name: n, text: read(`.github/workflows/${n}`) }));
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
/** Job key → its block (comments removed), from the `jobs:` section only. */
const jobsOf = (text) => {
  const jobs = code(text).split(/^jobs:\n/m)[1] ?? '';
  return Object.fromEntries([...jobs.matchAll(/^ {2}([A-Za-z0-9_-]+):\n((?: {4}.*\n|\s*\n)*)/gm)].map((m) => [m[1], m[2]]));
};
const jobBlock = (text, key) => {
  const m = text.match(new RegExp(`^  ${key}:\\n((?:    .*\\n|\\s*\\n)*)`, 'm'));
  assert.ok(m, `job ${key} is missing`);
  return m[1];
};

test('CICD-12@poc FR 7, NFR-01@poc AC1: the PR workflow has a gitleaks job over the full history of the PR, pinned by commit', () => {
  const pr = read('.github/workflows/pr-checks.yml');
  assert.match(code(pr), /^on:\n(?:.*\n)*?  pull_request:/m);
  const job = jobBlock(pr, 'secrets');
  assert.match(job, /uses: gitleaks\/gitleaks-action@[0-9a-f]{40}\b/);
  assert.match(job, /fetch-depth: 0/);
  assert.match(job, /pull-requests: read/);
  assert.doesNotMatch(code(job), /continue-on-error|\|\| true/);
});

test('CICD-12@poc FR 7: a red `secrets` job blocks the PR — it is a required check of the PR workflow', () => {
  assert.ok(REQUIRED_WORKFLOWS.includes('.github/workflows/pr-checks.yml'));
  assert.ok(jobNames(read('.github/workflows/pr-checks.yml')).includes('secrets'));
  assert.doesNotMatch(code(jobBlock(read('.github/workflows/pr-checks.yml'), 'secrets')), /\bif:/);
});

test('CICD-12@poc FR 7: the whole history is scanned weekly by a separate scheduled workflow that fails on a finding', () => {
  const weekly = read('.github/workflows/secret-scan.yml');
  assert.match(code(weekly), /schedule:\n\s+- cron: "[^"]+ \* \* [0-9]"/);
  assert.match(weekly, /fetch-depth: 0/);
  assert.match(weekly, /uses: gitleaks\/gitleaks-action@[0-9a-f]{40}\b/);
  assert.doesNotMatch(code(weekly), /continue-on-error|\|\| true/);
});

test('CICD-12@poc FR 7: a scanner exception is never silent — every .gitleaksignore fingerprint follows a comment saying why', () => {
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

// The release build (CICD-05 FR1, release cloud C5b/C5c). Its push job is the only reader of the registry login secret.
const IMAGE_BUILD = 'image-build.yml';
const PUSH_JOB = 'api-push';
// The second push job of FR 11 (owner decision 2026-12-21 «Конвеєр, за вашою кнопкою»): the image of the restore drill.
const DRILL_IMAGE = 'drill-image.yml';
const DRILL_PUSH_JOB = 'drill-push';
const PUSHERS = {
  [IMAGE_BUILD]: { job: PUSH_JOB, needs: '[verify, api-image]' },
  [DRILL_IMAGE]: { job: DRILL_PUSH_JOB, needs: '[build]', extraIf: "vars.DRILL_IMAGE_BUILD_ENABLED == 'true'" },
};
// The delivery (CICD-12@cloud FR 12, release cloud C5c part 3). Its deploy job is the only reader of the delivery secret.
const DELIVERY = 'delivery.yml';
const DEPLOY_JOB = 'deploy';
// The weekly restore drill (CICD-07@cloud FR 3, release cloud C7a part 2): only its job `drill` has the environment `restore-drill`
// and the session; structure and the fifth stored value (owner answer «Власний ключ перевірки»): c7a-restore-drill-workflow.test.mjs.
const DRILL = 'restore-drill.yml';

// The owner-answers PR workflow (PRC-02, owner decision 2026-12-12) reads one fine-grained, single-repo token (contents and
// pull-requests write) to open the register PR so that the required checks run; absent, it creates nothing.
const PR_WORKFLOW = 'owner-answers-pr.yml';
// plan-status-sync.yml (PRC-02, owner decision 2026-12-15) sends the plan statuses the same way, with the same token.
const PR_WORKFLOWS = [PR_WORKFLOW, 'plan-status-sync.yml'];

test('CICD-12@poc FR 6: no workflow reads a secret other than the run token, so no provider or production key reaches CI', () => {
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
    if (name in PUSHERS) {
      // CICD-12@cloud FR 11: the registry login, primary variant (the copy of the exchange client secret).
      assert.deepEqual(used, ['OCI_EXCHANGE_CLIENT_SECRET'], `${name}: only the registry login secret, once`);
      continue;
    }
    if (name === DELIVERY) {
      // CICD-12@cloud FR 12: the delivery session, primary variant (another copy of the exchange client secret).
      assert.deepEqual(used, ['OCI_EXCHANGE_CLIENT_SECRET'], `${name}: only the delivery secret, once`);
      continue;
    }
    if (name === DRILL) {
      assert.deepEqual(used, ['OCI_EXCHANGE_CLIENT_SECRET'], `${name}: only the drill secret, once`);
      continue;
    }
    assert.deepEqual(used, [], `${name} reads a repository secret`);
  }
});

test('CICD-12@poc FR 6: PoC has no production deploy in the pipeline — no environment, OIDC token or cloud login in any workflow', () => {
  for (const { name, text } of workflows) {
    const c = code(text);
    if (name === INFRA) {
      const envs = [...c.matchAll(/^\s+environment:\s*(\S+)/gm)].map((m) => m[1]);
      assert.ok(envs.length > 0 && envs.every((e) => e === 'production'), `${name}: every environment is production`);
      continue;
    }
    if (name in PUSHERS) {
      const { job } = PUSHERS[name];
      // CICD-12@cloud FR 11: only the push job has an environment (registry) and an OIDC token; checked in full below.
      const jobs = jobsOf(text);
      for (const [key, block] of Object.entries(jobs)) {
        if (key === job) continue;
        assert.doesNotMatch(block, /^\s+environment:|id-token/m, `${name}: ${key}`);
      }
      assert.match(jobs[job] ?? '', /^ {4}environment: registry$/m);
      // Review #2046 N2: the build jobs and the push job still act on no cloud other than the registry push.
      assert.doesNotMatch(c, /\b(tofu|terraform) apply\b|oci-cli|aws-actions|google-github-actions\/auth/, `${name} acts on a cloud`);
      continue;
    }
    if (name === DELIVERY) {
      // CICD-12@cloud FR 12: only the deploy job has an environment (production-deploy) and an OIDC token; checked in full below.
      const jobs = jobsOf(text);
      for (const [key, block] of Object.entries(jobs)) {
        if (key === DEPLOY_JOB) continue;
        assert.doesNotMatch(block, /^\s+environment:|id-token/m, `${name}: ${key}`);
      }
      assert.match(jobs[DEPLOY_JOB] ?? '', /^ {4}environment: production-deploy$/m);
      assert.doesNotMatch(c, /\b(tofu|terraform) apply\b|oci-cli|aws-actions|google-github-actions\/auth/, `${name} acts on a cloud`);
      continue;
    }
    if (name === DRILL) {
      const jobs = jobsOf(text);
      assert.deepEqual(Object.keys(jobs), ['drill'], `${name}: one job`);
      assert.match(jobs['drill'], /^ {4}environment: restore-drill$/m);
      assert.doesNotMatch(c, /\b(tofu|terraform) apply\b|oci-cli|aws-actions|google-github-actions\/auth/, `${name} acts on a cloud`);
      continue;
    }
    assert.doesNotMatch(c, /^\s+environment:/m, `${name} targets an environment`);
    assert.doesNotMatch(c, /id-token:\s*write/, `${name} asks for an OIDC token`);
    assert.doesNotMatch(c, /\b(tofu|terraform) apply\b|oci-cli|aws-actions|google-github-actions\/auth/, `${name} acts on a cloud`);
  }
});

test('CICD-12@poc FR 6: a workflow that a fork or a comment can steer does not run with secrets — no pull_request_target, no write-all', () => {
  for (const { name, text } of workflows) {
    const c = code(text);
    assert.doesNotMatch(c, /pull_request_target/, `${name} uses pull_request_target`);
    assert.doesNotMatch(c, /permissions:\s*write-all/, `${name} grants write-all`);
  }
});

test('CICD-12@poc FR 6: the check catches a violation (not hollow)', () => {
  const bad = 'steps:\n  - env:\n      K: ${{ secrets.PROVIDER_SANDBOX_KEY }}\n';
  assert.deepEqual([...code(bad).matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]), ['PROVIDER_SANDBOX_KEY']);
});

test('CICD-12@poc FR 6 (security review #1676): the owner-answers PR token reaches only the push step, through env', () => {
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

test('CICD-12@poc FR 6 (review #1676): the owner-answers and plan-status PR jobs run only from main', () => {
  for (const wf of PR_WORKFLOWS) {
    const { text } = workflows.find((w) => w.name === wf);
    assert.match(code(text), /^ {4}if: github\.ref == 'refs\/heads\/main'/mu, wf);
  }
});

// ---- CICD-12@cloud FR 11 (release cloud C5c, part 1): the registry login and the push of the API image ----------
// Owner decision 2026-12-19 «Без ключа, запасний — секрет»: the push job alone logs in, in the environment `registry`
// (main only), separate from the build; it runs no repository code. Structure only: nothing is run.
const CLOUD_ENVS = ['production', 'registry', 'production-deploy'];
// The one secret of `registry`: the copy of the exchange client secret (primary) or, fallback, the registry auth token.
const REGISTRY_SECRETS = ['OCI_EXCHANGE_CLIENT_SECRET', 'OCI_REGISTRY_AUTH_TOKEN'];
// The one secret of `production-deploy` (FR 12): another copy of the exchange client secret (primary) or, fallback, the
// API key of the delivery service user.
const DEPLOY_SECRETS = ['OCI_EXCHANGE_CLIENT_SECRET', 'OCI_DEPLOY_API_KEY'];
const NOT_CLOUD = ['GITHUB_TOKEN', 'OWNER_ANSWERS_PR_TOKEN'];
const secretsIn = (t) => [...t.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]).filter((s) => !NOT_CLOUD.includes(s));
const stepsOf = (job) => (job.split(/^ {4}steps:\n/m)[1] ?? '').split(/^(?= {6}- )/m).filter((s) => s.trim());
/** The shell text of a step: the `run:` value and its indented block. */
const runOf = (step) => {
  const m = /^(?: {8}| {6}- )run: ?\|?(.*)\n((?: {10,}.*\n|\s*\n)*)/m.exec(`${step}\n`);
  return m ? `${m[1]}\n${m[2]}` : '';
};
const nameOf = (step) => /^(?: {6}- | {8})name: (.*)$/m.exec(step)?.[1] ?? '';
// Repository code, a dependency install or a build: none may run in the push job.
const REPO_CODE =
  /\b(node|npm|npx|pnpm|corepack|yarn|pip3?|python3?|apt(-get)?|brew|tofu|terraform|git)\b|docker (build|buildx|run|load|compose)|\btools\/|\binfra\/|\bapps\/|\.\/|\bsource\s|\b(ba)?sh\s+\S+\.sh\b/;

const PUSH_HEAD_KEYS = ['needs', 'if', 'runs-on', 'timeout-minutes', 'environment', 'permissions', 'env'];
// Security review #2046 N2: the registry host is an OCI registry (`<region key>.ocir.io`), so a wrong variable or a
// tampered build output cannot send the session token to another host.
const OCIR_HOST = '[a-z0-9-]+\\.ocir\\.io';

/** Every rule of FR 11 on the text of a workflow with a push job; [] when it holds. */
function pushRuleProblems(text, spec = PUSHERS[IMAGE_BUILD]) {
  const p = [];
  const jobs = jobsOf(text);
  const push = jobs[spec.job];
  if (!push) return ['no push job'];
  for (const [key, block] of Object.entries(jobs)) {
    if (key === spec.job) continue;
    if (/^\s+environment:/m.test(block)) p.push(`${key}: an environment`);
    if (/id-token/.test(block)) p.push(`${key}: an OIDC token`);
    if (secretsIn(block).length || /\bsecrets\./.test(block)) p.push(`${key}: a secret`);
    if (/docker (login|push)|skopeo|--push\b|type=registry|push=true/.test(block)) p.push(`${key}: a registry login or push`);
  }
  const on = /^on:\n((?: {2}.*\n)*)/m.exec(code(text))?.[1] ?? '';
  if (on.trim() !== 'workflow_dispatch:') p.push('workflow: not started by hand only');
  const [head] = push.split(/^ {4}steps:\n/m);
  // Review #2046 N2: only these job keys; a `container:` or `services:` (a third-party image next to the secret) or
  // `defaults:` (a shell or working directory for every step) is refused.
  for (const [, key] of head.matchAll(/^ {4}([A-Za-z0-9_-]+):/gm))
    if (!PUSH_HEAD_KEYS.includes(key)) p.push(`push: job key «${key}» is not allowed`);
  if (!/^ {4}environment: registry$/m.test(head)) p.push('push: the environment is not registry');
  const cond = /^ {4}if: (.*)$/m.exec(head)?.[1] ?? '';
  if (!cond.startsWith("${{ github.repository == 'minakovval/Willowsum' && github.ref == 'refs/heads/main' && ") || /\|\||always\(\)|!(?!=)/.test(cond))
    p.push('push: not limited to main');
  if (spec.extraIf && !cond.includes(`&& ${spec.extraIf} &&`)) p.push(`push: not limited by ${spec.extraIf}`);
  if (!head.split('\n').includes(`    needs: ${spec.needs}`)) p.push('push: does not wait for the build');
  const perms = (/^ {4}permissions:\n((?: {6}.*\n)*)/m.exec(head)?.[1] ?? '').replace(/\s*#.*$/gm, '').trim();
  if (perms !== 'id-token: write') p.push(`push: permissions are «${perms}», not only id-token: write`);
  if (/secrets\./.test(head)) p.push('push: a secret outside a step');
  const steps = stepsOf(push);
  for (const s of steps) {
    for (const m of s.matchAll(/uses: (\S+)/g))
      if (!/^actions\/download-artifact@[0-9a-f]{40}$/.test(m[1])) p.push(`push: action ${m[1]} (only download-artifact, pinned by commit)`);
    const run = runOf(s);
    if (REPO_CODE.test(run)) p.push(`push: «${nameOf(s)}» runs repository code, a build or an install`);
    if (/\$\{\{/.test(run)) p.push(`push: «${nameOf(s)}» has an expression inside run`);
  }
  const withSecret = steps.filter((s) => /\bsecrets\./.test(s));
  if (withSecret.length !== 1) return [...p, `push: ${withSecret.length} steps read a secret, not one`];
  const login = withSecret[0];
  const used = [...new Set(secretsIn(login))];
  if (used.length !== 1 || !REGISTRY_SECRETS.includes(used[0])) p.push(`push: the login step reads ${used.join(', ') || 'nothing'}`);
  for (const line of login.split('\n').filter((l) => /secrets\./.test(l)))
    if (!/^ {10}[A-Z][A-Z0-9_]*: \$\{\{ secrets\.[A-Z0-9_]+ \}\}$/.test(line)) p.push('push: the secret reaches the login step other than as its env');
  if (!/^Log in to the registry/.test(nameOf(login))) p.push('push: the step with the secret is not the login step');
  if (!/docker login [^\n]*--password-stdin/.test(runOf(login))) p.push('push: the login does not read the password from stdin');
  const i = steps.indexOf(login);
  const before = steps.slice(0, i).map(runOf).join('\n');
  if (!/sha256sum -c/.test(before) || !/"\$DIGEST"/.test(before)) p.push('push: the artifact and its digest are not checked before the login');
  if (!before.includes(`[[ "$IMAGE" =~ ^${OCIR_HOST}/`)) p.push('push: the registry reference is not pinned to an OCI registry host');
  const loginRun = runOf(login);
  const hostCheck = loginRun.indexOf(`[[ "$host" =~ ^${OCIR_HOST}$ ]] || { echo "::error::`);
  const firstCall = loginRun.search(/\bcurl\b/);
  if (hostCheck < 0 || firstCall < 0 || hostCheck > firstCall) p.push('push: the registry host is not pinned before the first request');
  const after = steps.slice(i + 1);
  if (after.length !== 2) return [...p, `push: ${after.length} steps after the login, not push and logout`];
  const [pushStep, logout] = after;
  // Review #2046 N1: the build's provenance attestation wraps the image in an index; `--all` copies that index as is.
  if (!/skopeo copy [^\n]*--all\b/.test(runOf(pushStep))) p.push('push: skopeo copy without --all (the index would be reduced to one platform)');
  if (!/skopeo copy [^\n]*--preserve-digests/.test(runOf(pushStep)) || !/"\$DIGEST"/.test(runOf(pushStep))) p.push('push: not pushed by the checked digest');
  if (!/^ {8}if: always\(\)$/m.test(logout) || !/docker logout/.test(runOf(logout)) || !/rm -rf "\$DOCKER_CONFIG"/.test(runOf(logout)))
    p.push('push: no logout that always runs and removes the docker configuration');
  return p;
}

test('CICD-12@cloud FR 11: the push job alone logs in, in `registry` from main, runs no repository code, reads the secret only in the login step and logs out', () => {
  const { text } = workflows.find((w) => w.name === IMAGE_BUILD);
  assert.deepEqual(pushRuleProblems(text), []);
});

test('CICD-12@cloud FR 11: the rule check is not hollow — each broken rule is caught', () => {
  const { text } = workflows.find((w) => w.name === IMAGE_BUILD);
  const swap = (from, to) => {
    assert.ok(text.includes(from), `fixture anchor missing: ${from.slice(0, 60)}`);
    return text.replace(from, to);
  };
  const mutants = {
    'build job with an environment': swap('  api-image:\n', '  api-image:\n    environment: registry\n'),
    'build job with an OIDC token': swap('  web:\n', '  web:\n    permissions:\n      id-token: write\n'),
    'push job in production': swap('    environment: registry\n', '    environment: production\n'),
    'push job from any branch': swap("    if: ${{ github.repository == 'minakovval/Willowsum' && github.ref == 'refs/heads/main' && vars", "    if: ${{ always() && vars"),
    'push job with contents': swap('    permissions:\n      id-token: write', '    permissions:\n      contents: read\n      id-token: write'),
    'checkout in the push job': swap('      - uses: actions/download-artifact@', '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262\n      - uses: actions/download-artifact@'),
    'unpinned action': text.replace(/(api-push:[\s\S]*?uses: actions\/download-artifact@)[0-9a-f]{40}/, '$1v4'),
    'secret in the job env': swap('    environment: registry\n', '    environment: registry\n    env:\n      LEAK: ${{ secrets.OCI_EXCHANGE_CLIENT_SECRET }}\n'),
    'secret inside run': text.replace(/(      - name: Push by digest[\s\S]*?run: \|\n)/, '$1          echo "${{ secrets.OCI_EXCHANGE_CLIENT_SECRET }}"\n'),
    'repository code after the login': text.replace(/(      - name: Push by digest)/, '      - name: Extra\n        run: node tools/release-build/index.mjs verify\n$1'),
    'no logout': text.replace(/ {8}if: always\(\)\n/, ''),
    'no digest check': text.replace(/sha256sum -c/g, 'true'),
    // Review #2046 N1, N2 and security review #2046 N2.
    'push without --all': swap('skopeo copy --quiet --all --preserve-digests', 'skopeo copy --quiet --preserve-digests'),
    'container in the push job': swap('    environment: registry\n', '    environment: registry\n    container: ghcr.io/example/tools:latest\n'),
    'services in the push job': swap('    environment: registry\n', '    environment: registry\n    services:\n      helper:\n        image: ghcr.io/example/helper:latest\n'),
    'defaults in the push job': swap('    environment: registry\n', '    environment: registry\n    defaults:\n      run:\n        shell: bash\n'),
    'any registry host in the reference': swap('[[ "$IMAGE" =~ ^[a-z0-9-]+\\.ocir\\.io/', '[[ "$IMAGE" =~ ^[a-z0-9.-]+/'),
    'no host check before the token request': text.replace(/^ {10}\[\[ "\$host" =~ [^\n]*\n/m, ''),
  };
  for (const [what, bad] of Object.entries(mutants)) {
    assert.notEqual(bad, text, what);
    assert.ok(pushRuleProblems(bad).length > 0, `not caught: ${what}`);
  }
});

const drillImage = () => workflows.find((w) => w.name === DRILL_IMAGE).text;
/** The `run` script of a named step of the job. */
const scriptOf = (text, job, name) => runOf(stepsOf(jobsOf(text)[job]).find((s) => nameOf(s).startsWith(name)) ?? '').replace(/^ {10}/gm, '');

test('CICD-12@cloud FR 11: the drill image push job follows the same rules — by hand, from main, behind DRILL_IMAGE_BUILD_ENABLED, in `registry`; the build job has no id-token and no environment', () => {
  assert.deepEqual(pushRuleProblems(drillImage(), PUSHERS[DRILL_IMAGE]), []);
});

test('CICD-12@cloud FR 11: the drill image rule check is not hollow — each broken rule is caught', () => {
  const text = drillImage();
  const swap = (from, to) => {
    assert.ok(text.includes(from), `fixture anchor missing: ${from.slice(0, 60)}`);
    return text.replace(from, to);
  };
  const mutants = {
    'a pull request trigger': swap('  workflow_dispatch:\n', '  workflow_dispatch:\n  pull_request:\n'),
    'build job with an environment': swap('  build:\n', '  build:\n    environment: registry\n'),
    'build job with an OIDC token': swap('      contents: read\n', '      contents: read\n      id-token: write\n'),
    'push without the switch': swap(" && vars.DRILL_IMAGE_BUILD_ENABLED == 'true' && vars.OCI", ' && vars.OCI'),
    'push from any branch': swap("    needs: [build]\n    if: ${{ github.repository == 'minakovval/Willowsum' && github.ref == 'refs/heads/main' && ", '    needs: [build]\n    if: ${{ '),
    'push job in production': swap('    environment: registry\n', '    environment: production\n'),
    'checkout in the push job': swap('      - uses: actions/download-artifact@', '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262\n      - uses: actions/download-artifact@'),
    'no digest check': text.replace(/sha256sum -c/g, 'true'),
    'no logout': text.replace(/ {8}if: always\(\)\n/, ''),
  };
  for (const [what, bad] of Object.entries(mutants)) {
    assert.notEqual(bad, text, what);
    assert.ok(pushRuleProblems(bad, PUSHERS[DRILL_IMAGE]).length > 0, `not caught: ${what}`);
  }
});

test('CICD-12@cloud FR 11: the drill image logs in exactly as the API image does — the same login and logout steps, the same secret and variables', () => {
  const step = (name, job, prefix) => stepsOf(jobsOf(workflows.find((w) => w.name === name).text)[job]).find((s) => nameOf(s).startsWith(prefix))?.replace(/\n(\s*#.*)?(?=\n|$)/g, '').trim();
  for (const prefix of ['Log in to the registry', 'Log out']) {
    assert.ok(step(DRILL_IMAGE, DRILL_PUSH_JOB, prefix));
    assert.equal(step(DRILL_IMAGE, DRILL_PUSH_JOB, prefix), step(IMAGE_BUILD, PUSH_JOB, prefix), prefix);
  }
});

test('CICD-12@cloud FR 11: the drill image goes to the one API repository under a tag that is never a release tag, and the summary reference is what WS_DRILL_IMAGE takes', () => {
  const text = drillImage();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drill-image-'));
  fs.mkdirSync(path.join(dir, 'image'));
  const digest = `sha256:${'b'.repeat(64)}`;
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ manifests: [{ digest }] }));
  assert.equal(spawnSync('tar', ['-cf', path.join(dir, 'drill-image.tar'), '-C', dir, 'index.json']).status, 0);
  const base = { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_OUTPUT: path.join(dir, 'out'), GITHUB_STEP_SUMMARY: path.join(dir, 'sum'), GITHUB_ENV: path.join(dir, 'env') };
  const ref = spawnSync('bash', ['-ec', scriptOf(text, 'build', 'Digest, tarball hash')], {
    env: { ...base, REGISTRY_HOST: 'mad.ocir.io', REGISTRY_PATH: 'ns/willowsum-production', GITHUB_RUN_ID: '1234567', GITHUB_RUN_ATTEMPT: '2', PG_IMAGE: 'x' },
    encoding: 'utf8',
  });
  assert.equal(ref.status, 0, ref.stdout + ref.stderr);
  const out = Object.fromEntries(fs.readFileSync(base.GITHUB_OUTPUT, 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  assert.equal(out.ref, 'mad.ocir.io/ns/willowsum-production/api:drill-1234567-2');
  assert.doesNotMatch(out.ref.split(':')[1], /^[0-9a-f]{7}$/);
  fs.renameSync(path.join(dir, 'drill-image.tar'), path.join(dir, 'image/drill-image.tar'));
  fs.writeFileSync(path.join(dir, 'skopeo'), '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = --digestfile ] && printf %s "$DIGEST" >"$2"; shift; done\n', { mode: 0o755 });
  const check = (image) => spawnSync('bash', ['-ec', scriptOf(text, DRILL_PUSH_JOB, 'Check the tarball')], { env: { ...base, PATH: `${dir}:${base.PATH}`, IMAGE: image, DIGEST: out.digest, TARBALL_SHA256: out.tarball } }).status;
  assert.equal(check(out.ref), 0);
  for (const bad of [out.ref.replace(/drill-.*/, 'abcdef1'), out.ref.replace('/api:', '/drill:'), out.ref.replace('mad.ocir.io', 'example.com')]) assert.notEqual(check(bad), 0, bad);
  // the hand-over: another image digest or another tarball hash than the build job reported stops the job before the login
  const handOver = (DIGEST, TARBALL_SHA256) => spawnSync('bash', ['-ec', scriptOf(text, DRILL_PUSH_JOB, 'Check the tarball')], { env: { ...base, PATH: `${dir}:${base.PATH}`, IMAGE: out.ref, DIGEST, TARBALL_SHA256 } }).status;
  assert.notEqual(handOver(`sha256:${'c'.repeat(64)}`, out.tarball), 0, 'another image digest');
  assert.notEqual(handOver(out.digest, 'c'.repeat(64)), 0, 'another tarball');
  const push = scriptOf(text, DRILL_PUSH_JOB, 'Push by digest');
  const pushed = spawnSync('bash', ['-ec', push], { env: { ...base, PATH: `${dir}:${base.PATH}`, IMAGE: out.ref, DIGEST: digest, DOCKER_CONFIG: dir }, encoding: 'utf8' });
  assert.equal(pushed.status, 0, pushed.stderr);
  // the registry answers with another digest: the step fails and gives no reference for the server
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'skopeo'), `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = --digestfile ] && printf %s 'sha256:${'c'.repeat(64)}' >"$2"; shift; done\n`, { mode: 0o755 });
  const mismatch = spawnSync('bash', ['-ec', push], { env: { ...base, PATH: `${other}:${base.PATH}`, GITHUB_STEP_SUMMARY: path.join(other, 'sum'), IMAGE: out.ref, DIGEST: digest, DOCKER_CONFIG: dir } });
  assert.notEqual(mismatch.status, 0, 'the registry holds another digest');
  assert.equal(fs.existsSync(path.join(other, 'sum')), false);
  const server = /WS_DRILL_IMAGE=([^`\s]+)/.exec(fs.readFileSync(base.GITHUB_STEP_SUMMARY, 'utf8'))?.[1];
  assert.equal(server, `mad.ocir.io/ns/willowsum-production/api@${digest}`);
  // the check of restore-drill, as written there
  const pinned = /\[\[ "\$image" =~ (\S+) \]\]/.exec(read('infra/server/backup/restore-drill'))?.[1];
  assert.ok(new RegExp(pinned).test(server), 'restore-drill accepts the reference');
  fs.rmSync(dir, { recursive: true });
});

// The registry keeps no tag immutable (Oracle does not support it): the push step itself does not move an existing tag.
// The fake skopeo prints the errors skopeo 1.13 prints, recorded against a local registry.
test('CICD-12@cloud FR 11: the push step moves no existing tag and stops when it cannot tell whether the tag exists', () => {
  const push = scriptOf(workflows.find((w) => w.name === IMAGE_BUILD).text, PUSH_JOB, 'Push by digest');
  const index = '{"schemaVersion":2,"mediaType":"application/vnd.oci.image.index.v1+json","manifests":[]}\n';
  const digest = `sha256:${createHash('sha256').update(index).digest('hex')}`;
  const failed = (why) => `time="x" level=fatal msg="Error parsing image name \\"docker://mad.ocir.io/ns/w/api:abc1234\\": ${why}"`;
  const read404 = (why) => failed(`reading manifest abc1234 in mad.ocir.io/ns/w/api: ${why}`);
  const run = ({ manifest, error, expected = digest }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-tag-'));
    if (manifest) fs.writeFileSync(path.join(dir, 'manifest'), manifest);
    if (error) fs.writeFileSync(path.join(dir, 'error'), `${error}\n`);
    fs.writeFileSync(path.join(dir, 'skopeo'), `#!/bin/sh
echo "$@" >>"${dir}/calls"
if [ "$1" = inspect ]; then
  [ -f "${dir}/error" ] && { cat "${dir}/error" >&2; exit 1; }
  cat "${dir}/manifest"; exit 0
fi
while [ $# -gt 0 ]; do [ "$1" = --digestfile ] && printf %s "$DIGEST" >"$2"; shift; done
`, { mode: 0o755 });
    const r = spawnSync('bash', ['-ec', push], {
      env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, DOCKER_CONFIG: dir, GITHUB_STEP_SUMMARY: path.join(dir, 'sum'), TAG: 'abc1234', IMAGE: 'mad.ocir.io/ns/w/api:abc1234', DIGEST: expected },
      encoding: 'utf8',
    });
    const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n');
    fs.rmSync(dir, { recursive: true });
    assert.equal(calls[0], `inspect --raw --authfile ${dir}/config.json docker://mad.ocir.io/ns/w/api:abc1234`);
    return { status: r.status, out: r.stdout + r.stderr, copied: calls.some((c) => c.startsWith('copy ')) };
  };
  for (const why of ['manifest unknown', 'name unknown: name unknown', 'unknown: not found', 'StatusCode: 404, \\"Not Found\\"', 'received unexpected HTTP status: 404 Not Found']) {
    const r = run({ error: read404(why) });
    assert.deepEqual([r.status, r.copied], [0, true], `${why}: ${r.out}`);
  }
  const same = run({ manifest: index });
  assert.deepEqual([same.status, same.copied], [0, true], same.out);
  const other = run({ manifest: index, expected: `sha256:${'c'.repeat(64)}` });
  assert.deepEqual([other.status !== 0, other.copied], [true, false], other.out);
  assert.match(other.out, /::error::the tag abc1234 already holds another image/);
  for (const error of [
    read404('unauthorized: authentication required'),
    read404('denied: denied'),
    read404('received unexpected HTTP status: 500 Internal Server Error'),
    failed('pinging container registry mad.ocir.io: StatusCode: 404, \\"\\"'),
  ]) {
    const r = run({ error });
    assert.deepEqual([r.status !== 0, r.copied], [true, false], `${error}: ${r.out}`);
    assert.ok(r.out.includes(error), 'the error text of skopeo is shown');
    assert.match(r.out, /::error::cannot tell whether the tag abc1234 exists/);
  }
});

test('CICD-12@cloud FR 11, FR 12, criterion «Секрети хмари в GitHub»: at most five stored cloud secret values, only in production, registry, production-deploy and restore-drill, one in each of the last three', () => {
  const stored = new Set();
  for (const { name, text } of workflows) {
    for (const [key, block] of Object.entries(jobsOf(text))) {
      const used = secretsIn(block);
      if (!used.length) continue;
      const env = /^ {4}environment: (\S+)$/m.exec(block)?.[1];
      // restore-drill is the drill's environment only: no other workflow may put a secret there, and the drill nowhere else.
      const allowed = name === DRILL ? ['restore-drill'] : CLOUD_ENVS;
      assert.ok(allowed.includes(env), `${name} ${key}: a cloud secret outside ${allowed.join(', ')}`);
      for (const s of used) stored.add(`${env}/${s}`);
    }
  }
  assert.ok(stored.size <= 5, [...stored].join(', '));
  assert.deepEqual([...stored].filter((s) => s.startsWith('restore-drill/')), ['restore-drill/OCI_EXCHANGE_CLIENT_SECRET'], 'the drill keeps one copy of the exchange client_secret');
  const registry = [...stored].filter((s) => s.startsWith('registry/'));
  assert.equal(registry.length, 1, registry.join(', '));
  assert.ok(REGISTRY_SECRETS.includes(registry[0].split('/')[1]));
  const deploy = [...stored].filter((s) => s.startsWith('production-deploy/'));
  assert.equal(deploy.length, 1, deploy.join(', '));
  assert.ok(DEPLOY_SECRETS.includes(deploy[0].split('/')[1]));
});

test('CICD-12@cloud FR 11: the push job needs no stored registry credential in the primary variant — it exchanges its OIDC token and keeps the secret off the command line', () => {
  const login = stepsOf(jobsOf(workflows.find((w) => w.name === IMAGE_BUILD).text)[PUSH_JOB]).find((s) => /secrets\./.test(s));
  const run = runOf(login);
  assert.match(run, /grant-type:token-exchange/);
  assert.match(run, /requested_token_type=urn:oci:token-type:oci-upst/);
  assert.match(run, /curl [^\n]*-K -/, 'the client secret and the tokens go to curl on stdin');
  assert.doesNotMatch(run, /curl [^\n]*(-u |--user |-H "Authorization)/, 'no credential on a command line');
  assert.match(run, /::add-mask::/);
  assert.match(run, /trap 'rm -rf "\$work"' EXIT/, 'the session key is deleted at exit');
});

test('CICD-12@cloud FR 11: the registry push policy is owner-root code, off until the owner names the group, narrowed to the one API repository by its name', () => {
  const tf = code(read('infra/start-owner/access.tf'));
  const block = /resource "oci_identity_policy" "registry_push" \{\n([\s\S]*?)\n\}/.exec(tf)?.[1] ?? '';
  assert.match(block, /count\s+= var\.registry_push_group == "" \? 0 : 1/);
  const statements = [...block.matchAll(/"(Allow [^"]+)"/g)].map((m) => m[1]);
  assert.equal(statements.length, 1);
  // The whole statement, anchored: `manage repos` is bounded only by the name condition, so it is mandatory and alone.
  // No request.permission list: the refused first push is reported to come from it (not proven on our tenancy).
  assert.match(
    statements[0],
    /^Allow group \$\{var\.registry_push_group\} to manage repos in \$\{local\.compartment\} where target\.repo\.name = '\$\{local\.registry_repository\}'$/,
  );
  assert.match(read('infra/start-owner/locals.tf'), /registry_repository\s+= "\$\{local\.name\}\/api"/, 'the name registry.tf gives the repository');
  const repo = code(read('infra/start-owner/registry.tf'));
  assert.match(repo, /display_name\s+= local\.registry_repository\n/);
  assert.match(repo, /is_public\s+= false/);
  assert.doesNotMatch(repo, /is_immutable/, 'Oracle does not support the flag');
  assert.match(repo, /prevent_destroy = true/);
  assert.match(read('infra/start-owner/variables.tf'), /variable "registry_push_group" \{[^}]*default\s+= ""/s);
  assert.doesNotMatch(read('infra/start-owner/env/production.tfvars'), /registry_push_group/, 'still off in production');
  assert.doesNotMatch(tf, /\bci\b[^\n]*registry_push|registry_push[^\n]*willowsum-ci/, 'not the group of infra.yml');
});

// Security review #2046: the digest checks of the push job fail closed, the tokens are masked, the registry token goes
// to docker login on stdin only. Each test kills a mutant the rule check above let through.
const pushJob = jobsOf(read(`.github/workflows/${IMAGE_BUILD}`))[PUSH_JOB] ?? '';
const pushStep = (name) => {
  const m = new RegExp(`^ {6}- name: ${name}\\n((?: {8,}.*\\n|\\s*\\n)*)`, 'm').exec(pushJob);
  assert.ok(m, `step «${name}» is missing`);
  return m[1];
};

test('CICD-12@cloud FR 11 (security review #2046): the tarball hash and the image digest are checked fail-closed before the login', () => {
  const check = pushStep('Check the tarball and the image digest');
  assert.match(check, /^ {10}echo "\$TARBALL_SHA256  \$tar" \| sha256sum -c --quiet -$/m, 'sha256sum -c ends the pipeline');
  assert.doesNotMatch(check, /\|\| true|\|\| :|set \+e/);
  assert.match(check, /= "\$DIGEST" \]( \\\n\s*)?\s*\|\| \{ echo "::error::[^"]*"; exit 1; \}/, 'a differing digest exits');
});

test('CICD-12@cloud FR 11 (security review #2046): the pushed digest must equal the checked one, else the job fails', () => {
  const p = pushStep('Push by digest');
  assert.match(p, /\[ "\$\(cat "\$RUNNER_TEMP\/pushed\.digest"\)" = "\$DIGEST" \] \|\| \{ echo "::error::[^"]*"; exit 1; \}/);
  assert.doesNotMatch(p, /\|\| true|\|\| :|set \+e/);
});

test('CICD-12@cloud FR 11 (security review #2046): every token the login step obtains is masked', () => {
  const login = pushStep('Log in to the registry[^\\n]*');
  for (const v of ['jwt', 'upst', 'token']) assert.match(login, new RegExp(`echo "::add-mask::\\$${v}"`), v);
});

test('CICD-12@cloud FR 11 (security review #2046): the registry token reaches docker login only on stdin, never as an argument', () => {
  const lines = pushStep('Log in to the registry[^\\n]*').split('\n').filter((l) => /docker login/.test(l));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^ {10}printf '%s' "\$token" \| docker login --username BEARER_TOKEN --password-stdin "\$host"$/);
});

// ---- CICD-12@cloud FR 12 (release cloud C5c, part 3): the delivery key and the delivery request -------------------------
// Owner decision 2026-12-19 «Окремий ключ для доставки»: only the deploy job of delivery.yml, in `production-deploy`
// (main only), after the approval, gets a cloud session of its own and writes the one delivery request into the bucket
// (since 2027-01-01 the server fetches it itself, ADR-0016 variant (а)). Structure,
// plus one run of its command step against a stub `curl` (nothing reaches a network).
// `outputs`: the server journal line for the journal job (C5e part 2, CICD-05@cloud FR 6).
const DEPLOY_HEAD_KEYS = ['needs', 'if', 'runs-on', 'timeout-minutes', 'environment', 'permissions', 'outputs', 'env'];
const IDCS_URL = 'https:\/\/idcs-[0-9a-f]{32}\\.identity\\.oraclecloud\\.com(:443)?$';

/** Every rule of FR 12 on the text of delivery.yml; [] when it holds. */
function deployRuleProblems(text) {
  const p = [];
  const c = code(text);
  if (!/^on:\n {2}workflow_dispatch:\n/m.test(c) || /^ {2}(push|pull_request|pull_request_target|schedule|workflow_call|workflow_run|repository_dispatch):/m.test(c))
    p.push('the workflow is not manual only');
  const jobs = jobsOf(text);
  const deploy = jobs[DEPLOY_JOB];
  if (!deploy) return [...p, 'no deploy job'];
  for (const [key, block] of Object.entries(jobs)) {
    if (key === DEPLOY_JOB) continue;
    if (/^\s+environment:/m.test(block)) p.push(`${key}: an environment`);
    if (/id-token/.test(block)) p.push(`${key}: an OIDC token`);
    if (/\bsecrets\./.test(block)) p.push(`${key}: a secret`);
    if (/instanceAgentCommands|oraclecloud\.com|token-exchange|\/opt\/willowsum\/deploy/.test(block)) p.push(`${key}: reaches the cloud or the server`);
  }
  const [head] = deploy.split(/^ {4}steps:\n/m);
  for (const [, key] of head.matchAll(/^ {4}([A-Za-z0-9_-]+):/gm)) if (!DEPLOY_HEAD_KEYS.includes(key)) p.push(`deploy: job key «${key}» is not allowed`);
  if (!/^ {4}environment: production-deploy$/m.test(head)) p.push('deploy: the environment is not production-deploy');
  const cond = /^ {4}if: (.*)$/m.exec(head)?.[1] ?? '';
  if (!cond.startsWith("${{ github.repository == 'minakovval/Willowsum' && github.ref == 'refs/heads/main' && ") || /\|\||always\(\)|!(?!=)/.test(cond))
    p.push('deploy: not limited to main');
  if (!/^ {4}needs: approve$/m.test(head)) p.push('deploy: does not wait for the approval');
  const perms = (/^ {4}permissions:\n((?: {6}.*\n)*)/m.exec(head)?.[1] ?? '').replace(/\s*#.*$/gm, '').trim();
  if (perms !== 'id-token: write') p.push(`deploy: permissions are «${perms}», not only id-token: write`);
  if (/secrets\./.test(head)) p.push('deploy: a secret outside a step');
  if (!/^ {6}TAG: \$\{\{ needs\.approve\.outputs\.tag \}\}$/m.test(head) || !/^ {6}DIGEST: \$\{\{ needs\.approve\.outputs\.digest \}\}$/m.test(head))
    p.push('deploy: the tag and digest do not come from the approval job');
  if (!/^ {6}ACTION: \$\{\{ needs\.approve\.outputs\.action \}\}$/m.test(head)) p.push('deploy: the action does not come from the approval job');
  if (/inputs\./.test(deploy)) p.push('deploy: reads the run inputs directly');
  const steps = stepsOf(deploy);
  for (const s of steps) {
    if (/^\s*(- )?uses:/m.test(s)) p.push(`deploy: «${nameOf(s)}» uses an action`);
    const run = runOf(s);
    if (REPO_CODE.test(run)) p.push(`deploy: «${nameOf(s)}» runs repository code, a build or an install`);
    if (/\$\{\{/.test(run)) p.push(`deploy: «${nameOf(s)}» has an expression inside run`);
  }
  const withSecret = steps.filter((s) => /\bsecrets\./.test(s));
  if (withSecret.length !== 1) return [...p, `deploy: ${withSecret.length} steps read a secret, not one`];
  const access = withSecret[0];
  const i = steps.indexOf(access);
  const used = [...new Set(secretsIn(access))];
  if (used.length !== 1 || !DEPLOY_SECRETS.includes(used[0])) p.push(`deploy: the access step reads ${used.join(', ') || 'nothing'}`);
  for (const line of access.split('\n').filter((l) => /secrets\./.test(l)))
    if (!/^ {10}[A-Z][A-Z0-9_]*: \$\{\{ secrets\.[A-Z0-9_]+ \}\}$/.test(line)) p.push('deploy: the secret reaches the access step other than as its env');
  if (!/^Get a delivery session/.test(nameOf(access))) p.push('deploy: the step with the secret is not the access step');
  const before = steps.slice(0, i).map(runOf).join('\n');
  for (const check of ['[[ "$TAG" =~ ^[0-9a-f]{7}$ && "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]', `[[ "$OCI_DOMAIN_URL" =~ ^${IDCS_URL} ]]`,
    '[[ "$OCI_DELIVERY_NAMESPACE" =~ ^[a-z0-9]{1,63}$ ]]', '[[ "$OCI_DELIVERY_BUCKET" =~ ^willowsum-[a-z]+-delivery$ ]]', '[[ "$OCI_REGION" =~ ^[a-z]{2}-[a-z]+-[0-9]+$ ]]'])
    if (!before.includes(check)) p.push(`deploy: not checked before the access step: ${check.slice(0, 40)}`);
  const accessRun = runOf(access);
  const domainCheck = accessRun.indexOf(`[[ "$OCI_DOMAIN_URL" =~ ^${IDCS_URL} ]]`);
  if (domainCheck < 0 || domainCheck > accessRun.search(/\bcurl\b/)) p.push('deploy: the identity domain is not pinned before the first request');
  if (!/grant-type:token-exchange/.test(accessRun) || !/oci-upst/.test(accessRun)) p.push('deploy: the access step does not exchange the OIDC token');
  if (/instanceAgentCommands|objectstorage/.test(accessRun)) p.push('deploy: the access step also reaches the delivery bucket or Run Command');
  const after = steps.slice(i + 1);
  if (after.length !== 2) return [...p, `deploy: ${after.length} steps after the access step, not the command and the cleanup`];
  const [command, cleanup] = after;
  const cmd = runOf(command);
  if (/\bsecrets\.|OCI_EXCHANGE_CLIENT_SECRET/.test(command)) p.push('deploy: the command step sees the secret');
  const hostCheck = cmd.indexOf('[[ "$host" =~ ^objectstorage\\.[a-z]{2}-[a-z]+-[0-9]+\\.oraclecloud\\.com$ ]] || { echo "::error::');
  if (hostCheck < 0 || hostCheck > cmd.search(/\bcurl\b/)) p.push('deploy: the storage host is not pinned before the first request');
  // ADR-0016 (а): the request carries the approved action, tag and digest, signed by a token of its own whose audience
  // names them — never the token of the Oracle exchange; it is written once, never over an existing object.
  if (!cmd.includes('audience="willowsum-delivery/v1/$ACTION/$TAG/${DIGEST:--}"') || !cmd.includes('--data-urlencode "audience=$audience"') || /OCI_DOMAIN_URL|work\/oidc\.json/.test(cmd))
    p.push('deploy: the request token is not bound to the action, tag and digest');
  if (!cmd.includes(`'{version: 1, action: $a, tag: $t, digest: $d, token: .}'`) || !cmd.includes('jq -Rs --arg a "$ACTION" --arg t "$TAG" --arg d "$DIGEST"'))
    p.push('deploy: the request does not hold exactly the approved action, tag and digest');
  if (!cmd.includes("-H 'if-none-match: *'")) p.push('deploy: the request may overwrite an object');
  if ((cmd.match(/call put /g) ?? []).length !== 1 || !cmd.includes('call put "$objects/requests/$name" ')) p.push('deploy: more than the one delivery request is written');
  if (/instanceAgentCommands|\/opt\/willowsum\/deploy/.test(cmd)) p.push('deploy: reaches into the server');
  if (!/\[ "\$state" = SUCCEEDED \] && \[ "\$exit_code" = 0 \] \\\n\s*\|\| \{ echo "::error::[^"]*"; exit 1; \}/.test(cmd)) p.push('deploy: a failed delivery does not fail the job');
  // Of the result only checked fields are shown; the file itself never.
  if (/\b(cat|head|tail|sed)\b[^\n]*result\.json/.test(cmd) || !cmd.includes('[[ "$line" =~ $journal_re ]] || line=""') || !cmd.includes("*) state=unexpected ;;"))
    p.push('deploy: something of the result is shown unchecked');
  if (!/^ {8}if: always\(\)$/m.test(cleanup) || !/rm -rf "\$RUNNER_TEMP\/deploy-session"/.test(runOf(cleanup))) p.push('deploy: the session is not always removed');
  return p;
}

const deliveryText = () => workflows.find((w) => w.name === DELIVERY).text;

test('CICD-12@cloud FR 12: only the deploy job, in production-deploy, manual, from main, after the approval, reads the delivery key in one access step and writes the one delivery request', () => {
  assert.deepEqual(deployRuleProblems(deliveryText()), []);
});

test('CICD-12@cloud FR 12: the delivery rule check is not hollow — each broken rule is caught', () => {
  const text = deliveryText();
  const swap = (from, to) => {
    assert.ok(text.includes(from), `fixture anchor missing: ${from.slice(0, 60)}`);
    return text.replace(from, to);
  };
  const mutants = {
    'push trigger': swap('on:\n  workflow_dispatch:\n', 'on:\n  push:\n  workflow_dispatch:\n'),
    'approval job with the environment': swap('  approve:\n', '  approve:\n    environment: production-deploy\n'),
    'approval job with an OIDC token': swap('      checks: read', '      checks: read\n      id-token: write'),
    'deploy job in registry': swap('    environment: production-deploy\n', '    environment: registry\n'),
    'deploy job in production': swap('    environment: production-deploy\n', '    environment: production\n'),
    'deploy from any branch': swap("    if: ${{ github.repository == 'minakovval/Willowsum' && github.ref == 'refs/heads/main' && vars", '    if: ${{ always() && vars'),
    'deploy without the approval': swap('    needs: approve\n', ''),
    'deploy with contents': swap('    permissions:\n      id-token: write', '    permissions:\n      contents: read\n      id-token: write'),
    'tag from the run input': swap('      TAG: ${{ needs.approve.outputs.tag }}', '      TAG: ${{ inputs.confirm }}'),
    'checkout in the deploy job': swap('      - name: Check the approved release', '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262\n      - name: Check the approved release'),
    'container in the deploy job': swap('    environment: production-deploy\n', '    environment: production-deploy\n    container: ghcr.io/example/tools:latest\n'),
    'secret in the job env': swap('    environment: production-deploy\n', '    environment: production-deploy\n    env:\n      LEAK: ${{ secrets.OCI_EXCHANGE_CLIENT_SECRET }}\n'),
    'secret in the command step': swap('      - name: Run the delivery command on the server and wait for its result\n', '      - name: Run the delivery command on the server and wait for its result\n        env:\n          K: ${{ secrets.OCI_EXCHANGE_CLIENT_SECRET }}\n'),
    'another secret': text.replace(/secrets\.OCI_EXCHANGE_CLIENT_SECRET \}\}/, 'secrets.OCI_STATE_SECRET_KEY }}'),
    'repository code in the deploy job': text.replace(/(      - name: Remove the delivery session)/, '      - name: Extra\n        run: node tools/release-build/index.mjs verify\n$1'),
    'no identity domain check': text.replace(/^ {10}\[\[ "\$OCI_DOMAIN_URL" =~ [^\n]*\n/gm, ''),
    'no bucket check': text.replace(/^ {10}\[\[ "\$OCI_DELIVERY_BUCKET" =~ [^\n]*\n/m, ''),
    'no storage host check': text.replace(/^ {10}\[\[ "\$host" =~ \^objectstorage[^\n]*\n/m, ''),
    'a token not bound to the content': swap('audience="willowsum-delivery/v1/$ACTION/$TAG/${DIGEST:--}"', 'audience="willowsum-delivery"'),
    'the audience of the Oracle exchange': swap('--data-urlencode "audience=$audience"', '--data-urlencode "audience=$OCI_DOMAIN_URL"'),
    'another digest in the request': swap('--arg d "$DIGEST"', '--arg d "$OTHER"'),
    'an overwrite': swap("-H 'if-none-match: *' ", ''),
    'action from the run input': swap('      ACTION: ${{ needs.approve.outputs.action }}', '      ACTION: ${{ inputs.action }}'),
    'a failure passes': swap('[ "$state" = SUCCEEDED ] && [ "$exit_code" = 0 ] \\', '[ "$state" = SUCCEEDED ] || true \\'),
    'the result printed as it is': swap('          # Only fixed words are printed.\n', '          cat "$work/result.json"\n'),
    'no cleanup': text.replace(/(      - name: Remove the delivery session\n) {8}if: always\(\)\n/, '$1'),
  };
  for (const [what, bad] of Object.entries(mutants)) {
    assert.notEqual(bad, text, what);
    assert.ok(deployRuleProblems(bad).length > 0, `not caught: ${what}`);
  }
});

test('CICD-12@cloud FR 12: no other workflow uses production-deploy, writes a delivery request or calls the server script; the exchange in delivery.yml is in the deploy job only', () => {
  for (const { name, text } of workflows) {
    const c = code(text);
    if (name === DELIVERY) {
      const jobs = jobsOf(text);
      const where = (re) => Object.entries(jobs).filter(([, b]) => re.test(b)).map(([k]) => k);
      assert.deepEqual(where(/production-deploy/), [DEPLOY_JOB]);
      assert.deepEqual(where(/grant-type:token-exchange/), [DEPLOY_JOB]);
      assert.deepEqual(where(/call put |willowsum-delivery\/v1/), [DEPLOY_JOB]);
      assert.doesNotMatch(c, /instanceAgentCommands/, 'the delivery uses no Run Command');
      continue;
    }
    if (name === DRILL) {
      // Its own environment and its own script; it never touches the delivery environment or the deploy script.
      assert.doesNotMatch(c, /production-deploy|\/opt\/willowsum\/deploy|willowsum-delivery|OCI_DELIVERY/, name);
      continue;
    }
    assert.doesNotMatch(c, /production-deploy|instanceAgentCommands|\/opt\/willowsum\/deploy|willowsum-delivery|OCI_DELIVERY/, name);
  }
});

test('CICD-12@cloud FR 12: the delivery session never reaches a command line or the log — stdin to curl, masked tokens, the key removed at the end', () => {
  const steps = stepsOf(jobsOf(deliveryText())[DEPLOY_JOB]);
  const access = runOf(steps.find((s) => /secrets\./.test(s)));
  assert.match(access, /curl [^\n]*-K -/);
  assert.doesNotMatch(access, /curl [^\n]*(-u |--user |-H "Authorization)/, 'no credential on a command line');
  for (const v of ['jwt', 'upst']) assert.match(access, new RegExp(`echo "::add-mask::\\$${v}"`), v);
  assert.match(access, /mkdir -m 0700 "\$work"/);
  assert.match(access, /case "\$OCI_EXCHANGE_CLIENT_SECRET" in \*\[/, 'a secret that could break the curl configuration is refused');
  const command = runOf(steps.find((s) => /^Run the delivery command/.test(nameOf(s))));
  assert.doesNotMatch(command, /curl [^\n]*(-u |--user |-H "Authorization)/);
  assert.match(command, /echo "::add-mask::\$token"/, 'the token of the request is masked');
  assert.match(command, /printf '%s' "\$token" \| jq -Rs /, 'and goes to jq on stdin');
  assert.doesNotMatch(command, /--arg \w+ "\$token"|echo "\$token"/);
  assert.match(command, /keyId=\\\\"ST\$%s\\\\"[^\n]*\n\s+"\$\(cat "\$work\/session\.token"\)"/, 'the session token goes to curl in its stdin configuration');
});

/** The command step's shell text, run with a stub curl that plays GitHub's token endpoint and Object Storage (no network). */
function runCommandStep({ state, exit, action = 'release' }) {
  const step = stepsOf(jobsOf(deliveryText())[DEPLOY_JOB]).find((s) => /^Run the delivery command/.test(nameOf(s)));
  const script = runOf(step).split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cicd12-deploy-'));
  const bin = path.join(dir, 'bin');
  const work = path.join(dir, 'deploy-session');
  fs.mkdirSync(bin);
  fs.mkdirSync(work, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash
cat >/dev/null; out=""; url=""; body=""; a=("$@")
for ((i=0;i<\${#a[@]};i++)); do case "\${a[i]}" in -o) out="\${a[i+1]}";; --data-binary) body="\${a[i+1]#@}";; --data-urlencode) echo "\${a[i+1]}" >>"$AUD";; https://*) url="\${a[i]}";; esac; done
echo "$url" >>"$CALLS"; [ -z "$body" ] || cp "$body" "$BODY"
case "$url" in
  https://token.invalid/*) echo '{"value":"aaa.bbb.ccc"}' >"$out";;
  */o/requests/*) : >"$out";;
  */o/results/*) if [ ! -e "$BODY.polled" ]; then : >"$BODY.polled"; echo '{}' >"$out"; printf 404; exit 0; fi
    printf '{"version":1,"request":"4242-2.json","state":"%s","exit_code":%s,"reason":"","journal":""}' "$STATE" "$EXIT" >"$out";;
esac
printf 200
`, { mode: 0o755 });
  const key = spawnSync('openssl', ['genrsa', '-out', path.join(work, 'session.pem'), '2048'], { encoding: 'utf8' });
  assert.equal(key.status, 0, key.stderr);
  fs.writeFileSync(path.join(work, 'session.token'), 'synthetic-session');
  const env = {
    PATH: `${bin}:${process.env.PATH}`, CALLS: path.join(dir, 'calls'), BODY: path.join(dir, 'body.json'), AUD: path.join(dir, 'aud'), STATE: state, EXIT: String(exit),
    RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: path.join(dir, 'summary'), GITHUB_OUTPUT: path.join(dir, 'output'), ACTION: action, TAG: 'abcdef1',
    DIGEST: action === 'rollback' ? '' : `sha256:${'a'.repeat(64)}`, OCI_REGION: 'xx-test-1', OCI_DELIVERY_NAMESPACE: 'synthetic', OCI_DELIVERY_BUCKET: 'willowsum-test-delivery',
    GITHUB_RUN_ID: '4242', GITHUB_RUN_ATTEMPT: '2', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'synthetic', ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.invalid/oidc?v=1',
  };
  const r = spawnSync('bash', ['-c', script], { env, encoding: 'utf8' });
  const read1 = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '');
  const result = { status: r.status, stdout: r.stdout, stderr: r.stderr, calls: read1('calls').trim().split('\n'), body: read1('body.json'), audience: read1('aud'), summary: read1('summary') };
  fs.rmSync(dir, { recursive: true });
  return result;
}

test('CICD-12@cloud FR 12: the deploy job writes exactly one signed request with the approved tag and digest into the delivery bucket, only at the storage host of the region, and reports the result', () => {
  const ok = runCommandStep({ state: 'succeeded', exit: 0 });
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.body), { version: 1, action: 'release', tag: 'abcdef1', digest: `sha256:${'a'.repeat(64)}`, token: 'aaa.bbb.ccc' });
  assert.equal(ok.audience, `audience=willowsum-delivery/v1/release/abcdef1/sha256:${'a'.repeat(64)}\n`);
  const o = 'https://objectstorage.xx-test-1.oraclecloud.com/n/synthetic/b/willowsum-test-delivery/o';
  assert.deepEqual(ok.calls, ['https://token.invalid/oidc?v=1', `${o}/requests/4242-2.json`, `${o}/results/4242-2.json`, `${o}/results/4242-2.json`], '404 is «not yet»');
  assert.match(ok.summary, /state: SUCCEEDED, exit code: 0/);
  const failed = runCommandStep({ state: 'failed', exit: 1 });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /::error::the delivery did not succeed \(state FAILED, exit code 1\)/);
  const nonzero = runCommandStep({ state: 'succeeded', exit: 3 });
  assert.equal(nonzero.status, 1, 'a non-zero exit code fails the job');
  // C5e part 2 (CICD-08@cloud FR 3): the rollback is the second fixed form, with the tag and no digest.
  const back = runCommandStep({ state: 'succeeded', exit: 0, action: 'rollback' });
  assert.equal(back.status, 0, back.stderr);
  assert.deepEqual(JSON.parse(back.body), { version: 1, action: 'rollback', tag: 'abcdef1', digest: '', token: 'aaa.bbb.ccc' });
  assert.equal(back.audience, 'audience=willowsum-delivery/v1/rollback/abcdef1/-\n');
});

test('CICD-12@cloud FR 12, criterion «Принципали хмари, крім принципала перевірки відновлення, що мають право створювати Run Command»: the delivery group may create no Run Command; it only writes requests and reads results of the delivery bucket, off until the owner names the group', () => {
  const tf = code(read('infra/start-owner/access.tf'));
  const policies = [...tf.matchAll(/resource "oci_identity_policy" "([a-z_]+)" \{\n([\s\S]*?)\n\}/g)].map((m) => ({ name: m[1], body: m[2] }));
  const delivery = policies.find((x) => x.name === 'delivery');
  assert.ok(delivery, 'the delivery policy exists');
  assert.match(delivery.body, /count\s+= var\.delivery_group == "" \? 0 : 1/);
  const statements = [...delivery.body.matchAll(/"(Allow [^"]+)"/g)].map((m) => m[1]);
  const object = (prefix, permission) =>
    `Allow group \${var.delivery_group} to manage objects in \${local.compartment} where all {target.bucket.name = '\${local.bucket_delivery}', target.object.name = '${prefix}/*', any {request.permission = '${permission}'}}`;
  // Exactly these two: no overwrite, delete, list or bucket permission.
  assert.deepEqual(statements, [object('requests', 'OBJECT_CREATE'), object('results', 'OBJECT_READ')]);
  assert.match(delivery.body, /precondition \{\n\s+condition\s+= local\.delivery_group_key != local\.registry_push_group_key/, 'never the push group');
  // Both names are compared in one form, so 'Default'/'x' and x are the same group (review #2062 N2).
  const key = (v) => {
    const m = new RegExp(`\\n\\s+${v}_key\\s+= replace\\(replace\\(lower\\(var\\.${v}\\), "/\\^'default'//", ""\\), "'", ""\\)\\n`).exec(tf);
    assert.ok(m, `${v} is normalised`);
    return (g) => g.toLowerCase().replace(/^'default'\//, '').replaceAll("'", '');
  };
  const dk = key('delivery_group');
  const pk = key('registry_push_group');
  for (const [a, b] of [["'Default'/'willowsum-push'", 'willowsum-push'], ['willowsum-push', "'willowsum-push'"], ['Willowsum-Push', "'default'/'willowsum-push'"]]) assert.equal(dk(a), pk(b), `${a} = ${b}`);
  assert.notEqual(dk("'Other'/'willowsum-push'"), pk('willowsum-push'), 'another domain is another group');
  assert.match(delivery.body, /precondition \{\n\s+condition\s+= !can\(regex\("willowsum-ci'\?\$", var\.delivery_group\)\)/, 'never the group of infra.yml (willowsum-ci)');
  // Nobody else: no other policy of the owner root names Run Command creation; the server only fetches its own commands.
  // The drill policy (allowed by the changed criterion, owner decision 2026-12-20) is the one
  // more principal that starts a Run Command, only on the one server: its shape is checked in c7a-restore-drill-workflow.test.mjs.
  for (const { name, body } of policies.filter((x) => x.name !== 'drill')) {
    for (const s of [...body.matchAll(/"(Allow [^"]+)"/g)].map((m) => m[1])) {
      if (!/instance-agent-command/.test(s)) continue;
      assert.equal(name, 'server', `${name}: ${s}`);
      assert.equal(s, "Allow ${local.server_group} to use instance-agent-command-execution-family in ${local.compartment} where request.instance.id = target.instance.id");
    }
  }
  assert.doesNotMatch(read('infra/start-owner/env/production.tfvars'), /delivery_group/, 'still off in production');
  assert.match(read('infra/start-owner/variables.tf'), /variable "delivery_group" \{[^}]*default\s+= ""/s);
  // The pipeline root (infra.yml, group willowsum-ci) has no IAM at all: it cannot give itself Run Command.
  for (const f of fs.readdirSync(new URL('infra/start/', root)).filter((n) => n.endsWith('.tf')))
    assert.doesNotMatch(code(read(`infra/start/${f}`)), /instance-agent-command|oci_identity_policy/, f);
});

test('CICD-12@cloud FR 12: only the drill group may read the one server, and nothing else about instances, where the server lives', () => {
  const tf = code(read('infra/start-owner/access.tf'));
  const block = /resource "oci_identity_policy" "run_command_target" \{\n([\s\S]*?)\n\}/.exec(tf)?.[1] ?? '';
  assert.match(block, /^ {2}count\s+= var\.drill_group == "" \? 0 : 1$/m, 'off while the group is empty');
  assert.match(block, /^ {2}compartment_id\s+= local\.server_compartment_id$/m, 'attached to the compartment of the server');
  // Verb read, type instances, always the one-server condition.
  assert.ok(block.includes(`  statements = [\n    "Allow group \${var.drill_group} to read instances in \${local.server_scope} where target.instance.id = '\${var.server_ocid}'",\n  ]`), 'the exact statement');
  assert.equal([...block.matchAll(/"Allow /g)].length, 1);
  assert.match(tf, /^ {2}server_scope = local\.server_compartment_id == var\.tenancy_ocid \? "tenancy" : "compartment id \$\{local\.server_compartment_id\}"$/m);
  assert.match(read('infra/start-owner/locals.tf'), /server_compartment_id = var\.server_compartment_ocid != "" \? var\.server_compartment_ocid : var\.tenancy_ocid/);
});

test('CICD-12@cloud FR 12: no other statement of the owner root gives the delivery or the drill group anything', () => {
  const dir = 'infra/start-owner';
  const all = fs.readdirSync(new URL(`${dir}/`, root)).filter((n) => n.endsWith('.tf'))
    .flatMap((n) => [...code(read(`${dir}/${n}`)).matchAll(/"(Allow [^\n]*(?:delivery|drill)_group[^\n]*)",?$/gm)].map((m) => m[1]));
  const got = all.map((s) => /^Allow group \$\{var\.(delivery|drill)_group\} to (\w+) ([\w-]+) in /.exec(s)?.slice(1).join(' ')).sort();
  assert.deepEqual(got, [
    'delivery manage objects',
    'delivery manage objects',
    'drill manage instance-agent-command-family',
    'drill read instances',
  ]);
});
