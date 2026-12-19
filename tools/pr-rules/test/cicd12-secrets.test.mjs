import assert from 'node:assert/strict';
import fs from 'node:fs';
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
    if (name === IMAGE_BUILD) {
      // CICD-12@cloud FR 11: the registry login, primary variant (the copy of the exchange client secret).
      assert.deepEqual(used, ['OCI_EXCHANGE_CLIENT_SECRET'], `${name}: only the registry login secret, once`);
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
    if (name === IMAGE_BUILD) {
      // CICD-12@cloud FR 11: only the push job has an environment (registry) and an OIDC token; checked in full below.
      const jobs = jobsOf(text);
      for (const [key, block] of Object.entries(jobs)) {
        if (key === PUSH_JOB) continue;
        assert.doesNotMatch(block, /^\s+environment:|id-token/m, `${name}: ${key}`);
      }
      assert.match(jobs[PUSH_JOB] ?? '', /^ {4}environment: registry$/m);
      // Review #2046 N2: the build jobs and the push job still act on no cloud other than the registry push.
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
const CLOUD_ENVS = ['production', 'registry'];
// The one secret of `registry`: the copy of the exchange client secret (primary) or, fallback, the registry auth token.
const REGISTRY_SECRETS = ['OCI_EXCHANGE_CLIENT_SECRET', 'OCI_REGISTRY_AUTH_TOKEN'];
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
  /\b(node|npm|npx|pnpm|corepack|yarn|pip3?|python3?|apt(-get)?|brew|tofu|terraform|git)\b|docker (build|buildx|run|load|compose)|\btools\/|\binfra\/|\bapps\/|\.\/|\bsource\b|\b(ba)?sh\s+\S+\.sh\b/;

const PUSH_HEAD_KEYS = ['needs', 'if', 'runs-on', 'timeout-minutes', 'environment', 'permissions', 'env'];
// Security review #2046 N2: the registry host is an OCI registry (`<region key>.ocir.io`), so a wrong variable or a
// tampered build output cannot send the session token to another host.
const OCIR_HOST = '[a-z0-9-]+\\.ocir\\.io';

/** Every rule of FR 11 on the text of image-build.yml; [] when it holds. */
function pushRuleProblems(text) {
  const p = [];
  const jobs = jobsOf(text);
  const push = jobs[PUSH_JOB];
  if (!push) return ['no push job'];
  for (const [key, block] of Object.entries(jobs)) {
    if (key === PUSH_JOB) continue;
    if (/^\s+environment:/m.test(block)) p.push(`${key}: an environment`);
    if (/id-token/.test(block)) p.push(`${key}: an OIDC token`);
    if (secretsIn(block).length || /\bsecrets\./.test(block)) p.push(`${key}: a secret`);
    if (/docker (login|push)|skopeo|--push\b|type=registry|push=true/.test(block)) p.push(`${key}: a registry login or push`);
  }
  const [head] = push.split(/^ {4}steps:\n/m);
  // Review #2046 N2: only these job keys; a `container:` or `services:` (a third-party image next to the secret) or
  // `defaults:` (a shell or working directory for every step) is refused.
  for (const [, key] of head.matchAll(/^ {4}([A-Za-z0-9_-]+):/gm))
    if (!PUSH_HEAD_KEYS.includes(key)) p.push(`push: job key «${key}» is not allowed`);
  if (!/^ {4}environment: registry$/m.test(head)) p.push('push: the environment is not registry');
  const cond = /^ {4}if: (.*)$/m.exec(head)?.[1] ?? '';
  if (!cond.startsWith("${{ github.repository == 'minakovval/Willowsum' && github.ref == 'refs/heads/main' && ") || /\|\||always\(\)|!(?!=)/.test(cond))
    p.push('push: not limited to main');
  if (!/^ {4}needs: \[verify, api-image\]$/m.test(head)) p.push('push: does not wait for the build');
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

test('CICD-12@cloud FR 11, criterion «Секрети хмари в GitHub»: at most three stored cloud secret values, only in production and registry, one in registry', () => {
  const stored = new Set();
  for (const { name, text } of workflows) {
    for (const [key, block] of Object.entries(jobsOf(text))) {
      const used = secretsIn(block);
      if (!used.length) continue;
      const env = /^ {4}environment: (\S+)$/m.exec(block)?.[1];
      assert.ok(CLOUD_ENVS.includes(env), `${name} ${key}: a cloud secret outside production and registry`);
      for (const s of used) stored.add(`${env}/${s}`);
    }
  }
  assert.ok(stored.size <= 3, [...stored].join(', '));
  const registry = [...stored].filter((s) => s.startsWith('registry/'));
  assert.equal(registry.length, 1, registry.join(', '));
  assert.ok(REGISTRY_SECRETS.includes(registry[0].split('/')[1]));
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

test('CICD-12@cloud FR 11: the push-only policy is owner-root code, off until the owner names the group, limited to using the one API repository', () => {
  const tf = code(read('infra/start-owner/access.tf'));
  const block = /resource "oci_identity_policy" "registry_push" \{\n([\s\S]*?)\n\}/.exec(tf)?.[1] ?? '';
  assert.match(block, /count\s+= var\.registry_push_group == "" \? 0 : 1/);
  const statements = [...block.matchAll(/"(Allow [^"]+)"/g)].map((m) => m[1]);
  assert.equal(statements.length, 1);
  assert.match(statements[0], /^Allow group \$\{var\.registry_push_group\} to use repos in \$\{local\.compartment\} where all \{target\.repo\.name = '\$\{local\.registry_repository\}', /);
  assert.doesNotMatch(statements[0], /manage|tenancy|REPOSITORY_MANAGE|REPOSITORY_DELETE|REPOSITORY_CREATE/);
  assert.match(read('infra/start-owner/locals.tf'), /registry_repository\s+= "\$\{local\.name\}\/api"/, 'the name registry.tf gives the repository');
  assert.match(read('infra/start/registry.tf'), /display_name\s+= "\$\{local\.name\}\/api"/);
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
