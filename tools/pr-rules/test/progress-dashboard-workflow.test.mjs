// Security review of #617 (PRC-02): the progress-dashboard workflow. Each test kills a mutant the PR's own test let
// survive (mutants M11–M17 in the review).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const WF = '.github/workflows/progress-dashboard.yml';
const read = () => fs.readFileSync(path.join(ROOT, WF), 'utf8');
const code = (t) => t.replace(/(^|\s)#.*$/gm, '$1');
const job = (wf, name) => new RegExp(`^ {2}${name}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(wf)?.[1] ?? '';

test('PRC-02: progress dashboard workflow (#621, #1298): the triggers are exactly push to main, an opened, labelled, closed or reopened issue, the hourly schedule (owner, 2026-12-11) and workflow_dispatch (no workflow_call, issue_comment…)', () => {
  const on = /^on:\n((?: {2,}.*\n|\s*\n)*)/m.exec(code(read()))?.[1] ?? '';
  assert.equal(
    on.trim().replace(/\s+\n/g, '\n'),
    "push:\n    branches: [main]\n  issues:\n    types: [opened, labeled, closed, reopened]\n  schedule:\n    - cron: '17 * * * *'\n  workflow_dispatch:",
  );
});

test('PRC-02: progress dashboard workflow (#621): `publish` (write token) uses only download-artifact of this run and the gh-pages checkout', () => {
  const pub = code(job(read(), 'publish'));
  const uses = [...pub.matchAll(/uses: ([^@\s]+)@/g)].map((m) => m[1]);
  assert.deepEqual(uses, ['actions/download-artifact', 'actions/checkout']);
  // No cross-run artifact (run-id / github-token / repository): only this run's `build` output.
  assert.doesNotMatch(pub, /run-id|github-token|repository:|pattern:|merge-multiple/);
  assert.match(pub, /name: progress-dashboard\n/);
  // No checkout leaves the token in .git/config (build: main and the published gh-pages; publish: gh-pages).
  assert.equal([...code(read()).matchAll(/uses: actions\/checkout@/g)].length, 3);
  assert.equal([...code(read()).matchAll(/persist-credentials: false/g)].length, 3);
});

test('PRC-02: progress dashboard workflow (#621): `publish` runs only copy-and-push shell commands, no interpreter or file from the artifact or gh-pages', () => {
  const pub = code(job(read(), 'publish'));
  const run = /run: \|\n((?: {10}.*\n|\s*\n)*)/.exec(pub)?.[1] ?? '';
  assert.ok(run.trim(), 'the push step has a run block');
  assert.equal([...pub.matchAll(/^\s*(?:- )?run:/gm)].length, 1, 'one shell step');
  const allowed = [
    /^test -s "\$RUNNER_TEMP\/site\/(index\.html|coverage\.json|history\.json|dashboard\.json|legacy\.html|state\.json|next\.html|levels-view\.mjs|levels-lib\.mjs|today\.json|week\.json|review\.json|meta\.json)"$/,
    /^cp "\$RUNNER_TEMP\/site\/index\.html" "\$RUNNER_TEMP\/site\/coverage\.json" "\$RUNNER_TEMP\/site\/history\.json" "\$RUNNER_TEMP\/site\/dashboard\.json" "\$RUNNER_TEMP\/site\/legacy\.html" "\$RUNNER_TEMP\/site\/state\.json" "\$RUNNER_TEMP\/site\/next\.html" "\$RUNNER_TEMP\/site\/levels-view\.mjs" "\$RUNNER_TEMP\/site\/levels-lib\.mjs" "\$RUNNER_TEMP\/site\/today\.json" "\$RUNNER_TEMP\/site\/week\.json" "\$RUNNER_TEMP\/site\/review\.json" "\$RUNNER_TEMP\/site\/meta\.json" pages\/$/,
    /^cd pages$/,
    /^git config user\.(name|email) "[^"$`]+"$/,
    /^git add index\.html coverage\.json history\.json dashboard\.json legacy\.html state\.json next\.html levels-view\.mjs levels-lib\.mjs today\.json week\.json review\.json meta\.json$/,
    /^if git diff --cached --quiet; then echo "gh-pages is up to date"; exit 0; fi$/,
    /^git commit -q -m "Progress dashboard: coverage on main \$GITHUB_SHA"$/,
    /^AUTH="\$\(printf 'x-access-token:%s' "\$GH_TOKEN" \| base64 -w0\)"$/,
    /^echo "::add-mask::\$AUTH"$/,
    /^git -c "http\.\$GITHUB_SERVER_URL\/\.extraheader=AUTHORIZATION: basic \$AUTH" push origin HEAD:gh-pages$/,
  ];
  for (const line of run.split('\n').map((l) => l.trim()).filter(Boolean)) {
    assert.ok(allowed.some((re) => re.test(line)), `publish runs an unexpected command: ${line}`);
  }
});

test('PRC-02: progress dashboard workflow (#621): the only push in the workflow is a fast-forward to gh-pages (no force, no other ref)', () => {
  const wf = code(read());
  const pushes = wf.split('\n').filter((l) => /\bgit\b.*\bpush\b/.test(l));
  assert.equal(pushes.length, 1, pushes.join('\n'));
  assert.match(pushes[0], / push origin HEAD:gh-pages$/);
  assert.doesNotMatch(wf, /--force|\s-f\s|\+HEAD|--mirror|--delete|push-to|force_orphan/);
});

test('PRC-02: progress dashboard workflow (#621): the job token reaches only the push step, by env, never in a `run` line', () => {
  const wf = code(read());
  // Owner, 2026-12-04: the second use is the read-only build token of the token-report step (the next test).
  assert.equal([...wf.matchAll(/github\.token|GITHUB_TOKEN/g)].length, 2);
  assert.match(job(wf, 'publish'), /env:\n {10}GH_TOKEN: \$\{\{ github\.token \}\}\n {8}run: \|/);
});

test('PRC-02 (owner, 2026-12-04): in `build` the read-only job token reaches only the token-report dashboard step, by env', () => {
  const build = code(job(read(), 'build'));
  const steps = build.split(/\n(?= {6}- )/);
  const withToken = steps.filter((s) => /token/i.test(s.replace(/name: [^\n]*/, '').replace(/node tools\/token-report\//g, '').replace(/docs\/metrics\/(token-report|github-facts)\.jsonl/g, '')));
  assert.equal(withToken.length, 1, withToken.join('\n---\n'));
  const step = withToken[0];
  assert.match(step, /env:\n {10}GH_TOKEN: \$\{\{ github\.token \}\}\n {10}GH_REPO: \$\{\{ github\.repository \}\}\n {8}run: \|/);
  assert.match(step, /node tools\/token-report\/index\.mjs dashboard --format json /);
  // Owner, 2026-12-06: the one gh-pages file this step reads is the published state.json, as JSON data (--prev).
  assert.equal([...step.matchAll(/published\//g)].length, 1);
  assert.match(step, / --prev published\/state\.json --out /);
  assert.doesNotMatch(step, /uses:/);
  // The token never appears in a run line.
  assert.doesNotMatch(step.split('run: |')[1].replace(/tools\/token-report\//g, '').replace(/token-report\.jsonl/g, ''), /token|\$\{\{/i);
});

test('PRC-02 (owner, 2026-11-28): `build` reads the published gh-pages only as data — history.mjs and state.mjs --prev, no file of it is run or copied', () => {
  const build = code(job(read(), 'build'));
  assert.match(build, /ref: gh-pages\n {10}path: published\n {10}persist-credentials: false\n/);
  const uses = build.split('\n').filter((l) => /published\//.test(l));
  assert.equal(uses.length, 2, uses.join('\n'));
  assert.match(uses[0], /^ {10}node tools\/progress-dashboard\/history\.mjs --seed tools\/progress-dashboard\/history-seed\.json --prev published\/history\.json /);
  // owner, 2026-12-06: the forecast history is carried over from the published state.json, read as data
  assert.match(uses[1], /^ {10}node tools\/progress-dashboard\/state\.mjs --dashboard "\$RUNNER_TEMP\/site\/dashboard\.json" --prev published\/state\.json --out "\$RUNNER_TEMP\/site\/state\.json"$/);
  assert.doesNotMatch(build, /contents: write|git push/);
  // D1 of the dev dashboard: the level files read the published gh-pages directory as JSON data, without a token and without an agent.
  const lv = build.split('\n').filter((l) => /levels\.mjs/.test(l));
  assert.equal(lv.length, 1);
  assert.match(lv[0], /^ {8}run: node tools\/progress-dashboard\/levels\.mjs --state "\$RUNNER_TEMP\/site\/state\.json" --prev-dir published --out-dir "\$RUNNER_TEMP\/site" \\$/);
  // D4 (Д-21…Д-25): the journal and the A6 facts are files of the checkout, passed as paths; no token reaches this step.
  assert.match(build, /\n {10}--journal docs\/metrics\/token-report\.jsonl --facts docs\/metrics\/github-facts\.jsonl\n/);
});

test('PRC-02: progress dashboard workflow (#1284 security review N1): the token is read-only in `build`, write only for contents in `publish`, none at the top', () => {
  const wf = code(read());
  assert.match(wf, /^permissions: \{\}$/m, 'no default permissions for the whole workflow');
  const perms = (j) => (/ {4}permissions:\n((?: {6}.*\n)*)/.exec(code(job(wf, j)))?.[1] ?? '').split('\n').map((l) => l.trim()).filter(Boolean).sort();
  assert.deepEqual(perms('build'), ['contents: read', 'issues: read', 'pull-requests: read']);
  assert.deepEqual(perms('publish'), ['contents: write']);
  assert.equal([...wf.matchAll(/^\s*permissions:/gm)].length, 3, 'no other permissions block');
});
