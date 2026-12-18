import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { DAILY_CHECK_STEP, DAILY_WORKFLOW } from '../lib/fetch.mjs';
import { REQUIRED_WORKFLOWS, jobNames } from '../lib/workflows.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const WORKFLOWS = fs
  .readdirSync(path.join(ROOT, '.github/workflows'))
  .filter((n) => /\.ya?ml$/.test(n))
  .map((n) => `.github/workflows/${n}`);

/** The `permissions:` block of one job (indented 4 spaces under the job key). */
function jobPermissions(text, job) {
  const block = new RegExp(`^ {2}${job}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(text)?.[1] ?? '';
  const perms = /^ {4}permissions:\s*(\{\})?\n((?: {6}.*\n)*)/m.exec(block);
  if (!perms) return null;
  if (perms[1]) return {};
  return Object.fromEntries(
    perms[2]
      .split('\n')
      .filter(Boolean)
      .map((l) => /^\s*([\w-]+):\s*(\w+)/.exec(l))
      .map((m) => [m[1], m[2]]),
  );
}

test('jobNames: job keys, or a plain `name:`', () => {
  const yml = 'name: X\non: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - name: not a job\n  b-c: # comment\n    name: Bee\n  d:\n    name: ${{ matrix.x }}\nother:\n  e: 1\n';
  assert.deepEqual(jobNames(yml), ['a', 'Bee', 'd']);
});

test('jobNames: a matrix job is covered only by an aggregate job that compares needs.<key>.result with `success`, not listed', () => {
  const yml = [
    'jobs:',
    '  parts:',
    '    name: p ${{ matrix.part }}',
    '    strategy:',
    '      matrix:',
    '        part: [a, b]',
    '  agg:',
    '    needs: [changes, parts]',
    '    steps:',
    '      - env:',
    '          PARTS: ${{ needs.parts.result }}',
    '        run: |',
    '          test "$PARTS" = "success"',
    '  printer:',
    '    needs: printed',
    '    steps:',
    '      - run: echo "${{ needs.printed.result }}"',
    '  printed:',
    '    name: pr ${{ matrix.x }}',
    '  inline:',
    '    needs: gated',
    '    if: needs.gated.result == \'success\'',
    '  gated:',
    '    name: g ${{ matrix.x }}',
    '  other:',
    '    name: o ${{ matrix.x }}',
    '  listed:',
    '    needs:',
    '      - other', // needs `other` for ordering only: it never reads `needs.other.result`, so `other` stays listed
    '  lone:',
    '    name: l ${{ matrix.x }}',
    '  plain:',
    '    name: Plain',
    '  dep:',
    '    needs: plain',
    '',
  ].join('\n');
  // `lone` is needed by nobody: it stays listed by its key, so a missing check run is reported, never lost.
  assert.deepEqual(jobNames(yml), ['agg', 'printer', 'printed', 'inline', 'other', 'listed', 'lone', 'Plain', 'dep']);
});

// Owner, 2026-11-14 (#178 comment 6883729022 item 2): integration tests in shards; 5 shards since the owner's
// decision of 2026-11-27 (3 on 2026-11-21). `api` stays the one required check and fails unless the part `checks` and
// the shards (integration 1/5 … 5/5) passed; since 2026-12-17 (owner, option 2, narrowed by the lead) the shards are a
// job of their own, `api-integration`, that the path filter may skip.
test('CICD-02: the api integration tests run in 5 vitest shards behind the aggregate check `api`', () => {
  const wf = read('.github/workflows/pr-checks.yml');
  const block = (job) => new RegExp(`^ {2}${job}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(wf)?.[1] ?? '';
  const parts = block('api-parts');
  const integ = block('api-integration');
  for (const b of [parts, integ]) {
    assert.match(b, /^ {4}name: api \$\{\{ matrix\.part \}\}$/m);
    assert.match(b, /fail-fast: false/);
    // Every part has its own PostgreSQL service (cluster-wide roles never meet another part's).
    assert.match(b, /^ {4}services:\n {6}postgres:\n/m);
  }
  assert.deepEqual([...parts.matchAll(/^ {10}- part: (.+)$/gm)].map((m) => m[1]), ['checks']);
  assert.doesNotMatch(parts, /test:integration/);
  const shards = [...integ.matchAll(/^ {12}shard: (\S+)$/gm)].map((m) => m[1]);
  assert.deepEqual(shards, ['1/5', '2/5', '3/5', '4/5', '5/5']);
  // The integration step runs in every shard, with that shard, unconditionally.
  assert.match(integ, /- name: Integration tests on PostgreSQL 17 \(shard \$\{\{ matrix\.shard \}\}\)\n {8}env:\n {10}WS_SHARD: \$\{\{ matrix\.shard \}\}\n {8}run: pnpm --filter @willowsum\/api test:integration --shard="\$WS_SHARD"\n/);
  assert.doesNotMatch(integ, /^ {8}if:/m);
  const steps = parts.split(/^ {6}- /m).slice(1).filter((s) => !/^(uses: actions\/(checkout|setup-node)|name: (Enable pnpm|pnpm store path|Cache the pnpm store)|run: pnpm install)/.test(s));
  assert.ok(steps.length >= 9, String(steps.length));
  for (const s of steps) assert.match(s, /^ {8}if: matrix\.part == 'checks'$/m, s.split('\n')[0]);
  const api = block('api');
  assert.match(api, /^ {4}needs: \[changes, api-parts, api-integration\]$/m);
  assert.match(api, /^ {10}PARTS: \$\{\{ needs\.api-parts\.result \}\}$/m);
  assert.match(api, /test "\$PARTS" = "success"/);
  assert.doesNotMatch(api, /continue-on-error/);
  // Both jobs are covered by the gate, so neither is a required check by name.
  assert.deepEqual(jobNames(wf).filter((n) => /^api/.test(n)), ['api']);
});

test('CICD-01 FR 3: the required CI jobs are exactly the ones AGENTS.md lists', () => {
  const jobs = REQUIRED_WORKFLOWS.flatMap((wf) => jobNames(read(wf))).sort();
  assert.deepEqual(jobs, ['api', 'changes', 'e2e', 'infra', 'local-env', 'requirements', 'secrets', 'security', 'traceability', 'web']);
  const listed = /All CI checks green \(jobs ([^)]+)\)/.exec(read('AGENTS.md').replace(/\n\s*/g, ' '))[1];
  assert.deepEqual([...listed.matchAll(/`([\w-]+)`/g)].map((m) => m[1]).sort(), jobs);
});

test('CICD-03: every action is pinned to a full commit hash (NFR-11@poc FR 10)', () => {
  for (const wf of WORKFLOWS) {
    for (const m of read(wf).matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      assert.match(m[1], /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${wf}: ${m[1]}`);
    }
  }
});

test('ADR-0008: no workflow runs on pull_request_target; workflow_run only in screenshots-diff.yml (S1, ADR-0008 exception 2026-12-10)', () => {
  const code = (text) => text.replace(/#.*$/gm, '');
  for (const wf of WORKFLOWS) {
    assert.doesNotMatch(code(read(wf)), /pull_request_target/, wf);
    if (wf !== '.github/workflows/screenshots-diff.yml') assert.doesNotMatch(code(read(wf)), /workflow_run/, wf);
  }
});

test('ADR-0008: PR rule workflows have least-privilege tokens', () => {
  const label = read('.github/workflows/pr-sensitive-label.yml');
  assert.match(label, /^permissions: \{\}$/m);
  assert.deepEqual(jobPermissions(label, 'sensitive-label'), { contents: 'read', 'pull-requests': 'write' });

  const description = read('.github/workflows/pr-description.yml');
  assert.deepEqual(jobPermissions(description, 'traceability'), { contents: 'read', 'pull-requests': 'read' });
  assert.match(description, /types: \[opened, edited, reopened, synchronize, ready_for_review\]/);

  const daily = read('.github/workflows/daily-main-check.yml');
  assert.match(daily, /^permissions: \{\}$/m);
  assert.deepEqual(jobPermissions(daily, 'main-check'), {
    contents: 'read',
    'pull-requests': 'read',
    checks: 'read',
    actions: 'read',
    issues: 'write',
  });
  assert.match(daily, /schedule:\n\s+- cron: "\d+ \d+ \* \* \*"/, 'runs every day');
  assert.match(daily, /workflow_dispatch:/, 'can be run by hand');
});

test('ADR-0008: no checkout keeps the token, and inputs reach scripts only through env', () => {
  for (const wf of WORKFLOWS) {
    const text = read(wf);
    const checkouts = [...text.matchAll(/uses: actions\/checkout@\w+[^\n]*\n((?:\s{8,}.*\n)*)/g)];
    for (const c of checkouts) assert.match(c[1], /persist-credentials: false/, wf);
    for (const m of text.matchAll(/^\s*run:.*\$\{\{\s*(github\.event|inputs)\./gm)) assert.fail(`${wf}: ${m[0].trim()}`);
  }
});

test('review #87 item 7: the window starts at the last run whose check step succeeded — the step exists and never fails on findings', () => {
  const daily = read(`.github/workflows/${DAILY_WORKFLOW}`);
  assert.match(daily, new RegExp(`^ {6}- name: ${DAILY_CHECK_STEP}\\n {8}id: check$`, 'm'));
  assert.match(daily, /daily --issue --outputs /, 'the check step writes `alert` instead of failing');
  assert.match(daily, /if: steps\.check\.outputs\.alert == 'true'\n\s+run: node tools\/pr-rules\/index\.mjs alerted\n/, 'a later step fails the run');
});

test('PRC-02 (owner, 2026-11-13): the traceability files and the report are generated in CI, never committed', () => {
  const checks = read('.github/workflows/pr-checks.yml');
  const job = /^ {2}requirements:\n((?: {4,}.*\n|\s*\n)*)/m.exec(checks)[1];
  // Generation runs on every PR and must succeed (the step fails on errors), into an untracked place.
  assert.match(job, /index\.mjs --quiet --views --traceability --report "\$RUNNER_TEMP\/req-check-report\.md"/);
  // Only the committed views (and the migrated list) are compared with git; the generated files must not be tracked.
  assert.match(job, /git status --porcelain -- docs\/requirements tools\/req-check\/migrated\.json\)/);
  assert.doesNotMatch(job, /git status --porcelain -- [^\n]*docs\/traceability/);
  assert.match(job, /git ls-files -- docs\/traceability docs\/validation\/req-check-report\.md/);
  // A test naming an item that does not exist fails the job.
  assert.match(job, /run: node tools\/req-check\/index\.mjs --quiet --check-mentions\n/);
  // An item whose text changed since its fingerprint fails the job (owner decision 2026-11-16, items 6–7); since the initial fingerprints (item 9), an item a test names without one fails too.
  assert.match(job, /run: node tools\/req-check\/index\.mjs --quiet --check-fingerprints --require-fingerprints\n/);
  const ignore = read('.gitignore');
  assert.match(ignore, /^\/docs\/traceability\/$/m);
  assert.match(ignore, /^\/docs\/validation\/req-check-report\.md$/m);
});

test('PRC-02: main publishes the matrix and the report as the artifact `traceability`, read-only', () => {
  const wf = read('.github/workflows/requirements-traceability.yml');
  assert.match(wf, /^on:\n {2}push:\n {4}branches: \[main\]\n {2}workflow_dispatch:\n/m);
  assert.match(wf, /^permissions: \{\}$/m);
  assert.deepEqual(jobPermissions(wf, 'publish'), { contents: 'read' });
  // A manual run on another branch must not publish a `traceability` artifact that looks like main's.
  assert.match(wf, /^ {2}publish:\n(?: {4}#.*\n)* {4}if: github\.ref == 'refs\/heads\/main'\n/m);
  assert.match(wf, /--traceability --report docs\/traceability\/req-check-report\.md/);
  assert.match(wf, /uses: actions\/upload-artifact@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}name: traceability\n {10}path: docs\/traceability\/\n/);
  assert.doesNotMatch(wf, /secrets\.|id-token|contents: write|pull_request/);
});

test('PRC-02: no rule or skill says to commit the traceability files or the report', () => {
  const docs = ['AGENTS.md', 'README.md', '.github/pull_request_template.md', 'docs/requirements/README.md', ...ruleFiles().filter((f) => f !== 'AGENTS.md')];
  for (const rel of docs) {
    const text = read(rel).replace(/\s+/g, ' ');
    for (const sentence of text.split(/(?<=[.;:])\s/)) {
      if (!/docs\/traceability|req-check-report/.test(sentence) || !/\bcommit/i.test(sentence)) continue;
      assert.match(sentence, /not committed|never commit|git-ignored|not tracked|Do not commit/i, `${rel}: ${sentence}`);
    }
  }
});

test('PRC-02: skills that push or PATCH a PR body run the local description and label check first', () => {
  for (const skill of ['implement-requirement', 'fix-review-findings', 'change-requirement', 'sync-branch', 'screen-from-canvas', 'plan-wave']) {
    const text = read(`.claude/skills/${skill}/SKILL.md`);
    // Fetch first: the check diffs against origin/main (follow-up of #166).
    assert.match(text, /git fetch origin main\nnode tools\/pr-rules\/index\.mjs local --title /, skill);
  }
});

/** AGENTS.md, every SKILL.md and every reference file they link to (`.claude/references/`, `<skill>/references/`). */
function ruleFiles() {
  const out = ['AGENTS.md'];
  for (const name of fs.readdirSync(path.join(ROOT, '.claude/skills'))) {
    out.push(`.claude/skills/${name}/SKILL.md`);
    const refs = path.join(ROOT, '.claude/skills', name, 'references');
    if (fs.existsSync(refs)) for (const r of fs.readdirSync(refs)) out.push(`.claude/skills/${name}/references/${r}`);
  }
  for (const r of fs.readdirSync(path.join(ROOT, '.claude/references'))) out.push(`.claude/references/${r}`);
  return out;
}

test('owner, 2026-11-13: every moved rule stays reachable — each reference file is linked from AGENTS.md or a skill, every link resolves', () => {
  const linked = new Set();
  for (const rel of ruleFiles()) {
    const text = read(rel).replace(/`[^`\n]*`/g, ''); // links quoted as code are examples
    for (const m of text.matchAll(/\]\(([^)#\s]+\.md)\)/g)) {
      if (/^https?:/.test(m[1])) continue;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
      assert.ok(fs.existsSync(path.join(ROOT, target)), `${rel}: broken link ${m[1]}`);
      if (!rel.includes('/references/')) linked.add(target);
    }
  }
  for (const rel of ruleFiles().filter((f) => f.includes('references/'))) {
    assert.ok(linked.has(rel), `${rel} is linked from no SKILL.md and not from AGENTS.md`);
    assert.match(read(rel), /Read when /, `${rel}: says when to read it`);
  }
});

test('owner, 2026-11-13: a typical implementer start (AGENTS.md + implement-requirement) stays short', () => {
  const lines = (rel) => read(rel).split('\n').length;
  const total = lines('AGENTS.md') + lines('.claude/skills/implement-requirement/SKILL.md');
  // Before the split: 506 lines (324 + 182). The owner asked for at least 30 % less: at most 354.
  assert.ok(total <= 354, `AGENTS.md + implement-requirement: ${total} lines`);
});

// PRC-02 (owner decision 2026-11-19, docs/decisions/log/2026-11-19-owner-dashboard-coverage.md): the progress page
// headlines PoC coverage; CI writes it to gh-pages after each merge to main, with the least privilege.
test('PRC-02 (owner, 2026-11-19): main publishes the progress page and coverage.json to gh-pages, write token only in `publish`', () => {
  const wf = read('.github/workflows/progress-dashboard.yml');
  // #1298: an issue the owner opens from the page (owner-key or owner-limit marker) rebuilds the page.
  // Owner, 2026-12-11: also a closed or reopened answer, and an hourly schedule.
  assert.match(wf, /^on:\n {2}push:\n {4}branches: \[main\]\n {2}issues:\n {4}types: \[opened, labeled, closed, reopened\]\n {2}schedule:\n {4}- cron: '17 \* \* \* \*'\n {2}workflow_dispatch:\n/m);
  assert.match(wf, /^permissions: \{\}$/m);
  // #621: the group is on `publish` only, and never cancels a running publish.
  assert.doesNotMatch(wf, /^concurrency:/m);
  assert.match(wf, /^ {2}publish:\n(?: {4}.*\n)*? {4}concurrency:\n {6}group: progress-dashboard\n {6}cancel-in-progress: false\n/m);
  // #1299 review: two builds for one answer (opened + labeled) — the newer build cancels the older; publish never cancels.
  assert.match(wf, /^ {2}build:\n(?: {4}.*\n)*? {4}concurrency:\n {6}group: progress-dashboard-build\n {6}cancel-in-progress: true\n/m);
  // Owner, 2026-12-04: `build` also reads issues and PR bodies for token-report dashboard --github; read only.
  assert.deepEqual(jobPermissions(wf, 'build'), { contents: 'read', issues: 'read', 'pull-requests': 'read' });
  assert.deepEqual(jobPermissions(wf, 'publish'), { contents: 'write' });
  // build: main only, and an issues event only for the owner's own marked issue (#1298).
  assert.match(wf, /^ {2}build:\n(?: {4}.*\n)*? {4}if: >-\n {6}github\.ref == 'refs\/heads\/main' && \(github\.event_name != 'issues' \|\|\n {6}\(github\.event\.issue\.user\.login == github\.repository_owner &&\n/m);
  assert.match(wf, /^ {2}publish:\n(?: {4}.*\n)*? {4}if: github\.ref == 'refs\/heads\/main'\n/m, 'publish');
  assert.match(wf, /^ {2}publish:\n(?: {4}.*\n)*? {4}needs: build\n/m, 'publish waits for build');
  for (const job of ['build', 'publish']) {
    assert.match(wf, new RegExp(`^ {2}${job}:\\n(?: {4}.*\\n)*? {4}timeout-minutes: \\d+\\n`, 'm'), job);
  }
  assert.match(wf, /index\.mjs --quiet --coverage-json "\$RUNNER_TEMP\/site\/coverage\.json" --sha "\$GITHUB_SHA"/);
  // The job with the write token runs no repository code: no setup-node, no node, no pnpm; it pushes only to gh-pages.
  const publish = /^ {2}publish:\n((?: {4,}.*\n|\s*\n)*)/m.exec(wf)[1];
  assert.doesNotMatch(publish, /setup-node|\bnode |pnpm|npm /);
  assert.match(publish, /ref: gh-pages\n/);
  assert.match(publish, /push origin HEAD:gh-pages\n/);
  assert.equal([...wf.matchAll(/\bpush origin\b/g)].length, 1);
  // No secret beyond the job token, no OIDC, never on PR events.
  assert.doesNotMatch(wf.replace(/#.*$/gm, ''), /secrets\.|id-token|pull_request|pages: write/);
});

test('PRC-02 (owner, 2026-11-19): the progress page headlines coverage.json, shows «немає даних» without it, no made-up total', () => {
  const page = read('tools/progress-dashboard/index.html');
  assert.match(page, /Вимоги PoC покриті тестами/);
  assert.match(page, /var COVERAGE = 'coverage\.json';/);
  assert.match(page, /немає даних/);
  assert.match(page, />Темп</);
  // The old fallback for the plan estimate is gone: no number stands in for missing data.
  assert.doesNotMatch(page, /FALLBACK|\b251\b/);
});

test('PRC-02 (owner, 2026-11-27): the progress page shows «немає пунктів для підрахунку» for a requirement without numbered items and leaves it out of «Готово N з M» and block percentages', () => {
  const page = read('tools/progress-dashboard/index.html');
  assert.match(page, /var NO_ITEMS = 'немає пунктів для підрахунку';/);
  assert.match(page, /var NO_ITEMS_NOTE = 'У тексті вимоги немає нумерованих пунктів, готовність не вимірюється\.';/);
  // coverage.json with the new status passes the shape check.
  assert.match(page, /\['готово', 'у роботі', 'не почато', NO_ITEMS\]\.indexOf\(f\.status\) >= 0/);
  // Excluded from the block counts and the page total; the note line says so.
  assert.match(page, /if \(x\.f\.status === NO_ITEMS\) \{ unmeasured \+= 1; return; \}/);
  assert.match(page, / Готово ' \+ ready \+ ' з ' \+ measured \+ ' функцій\.'/);
  assert.match(page, /не враховано ні в «Готово», ні у відсотках блоків/);
  // An open PR never turns it into «у роботі»: only «не почато» is raised.
  assert.match(page, /var st = f\.status === 'не почато' && pr \? 'у роботі' : f\.status;/);
});
