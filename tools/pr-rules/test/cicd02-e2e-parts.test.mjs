// CICD-02: the e2e specs of a PR run as two parts (matrix job `e2e-parts`) behind the required check `e2e`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { apiIntegrationNeeded, e2eMainNeeded, heavyState, HEAVY_DEFERRED_JOB, jobsToRun, withoutDraftSkips } from '../lib/ci-paths.mjs';
import { jobNames } from '../lib/workflows.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const wf = fs.readFileSync(`${ROOT}.github/workflows/pr-checks.yml`, 'utf8');
const job = (name) => new RegExp(`^ {2}${name}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(wf)?.[1] ?? '';
const files = (...names) => names.map((filename) => ({ filename }));

test('two parts for every spec, one for selected specs; part values reach the run only through env', () => {
  const parts = job('e2e-parts');
  assert.match(parts, /^ {4}name: e2e \$\{\{ matrix\.part \}\}$/m);
  assert.match(parts, /^ {6}fail-fast: false/m);
  const [, one, two] = /include: \$\{\{ fromJSON\(needs\.changes\.outputs\.e2e_specs != '' && '([^']+)' \|\| '([^']+)'\) \}\}/.exec(parts);
  assert.deepEqual(JSON.parse(one).map((p) => [p.part, p.split]), [['part 1/1', '1/1']]);
  assert.deepEqual(JSON.parse(two).map((p) => [p.part, p.split]), [['part 1/2', '1/2'], ['part 2/2', '2/2']]);
  assert.equal(new Set(JSON.parse(two).map((p) => p.id)).size, 2);
  assert.match(parts, /^ {6}WS_E2E_PART: \$\{\{ matrix\.split \}\}$/m);
  assert.match(parts, /name: e2e-report-\$\{\{ matrix\.id \}\}$/m);
  assert.doesNotMatch(parts, /pass-with-no-tests|run:.*\$\{\{ *matrix\./);
});

test('the gate `e2e` is the required check and passes only when the parts succeeded', () => {
  const gate = job('e2e');
  assert.match(gate, /^ {4}needs: \[changes, e2e-parts\]$/m);
  assert.equal(/^ {4}if: (.*)$/m.exec(gate)[1], /^ {4}if: (.*)$/m.exec(job('e2e-parts'))[1]);
  assert.match(gate, /^ {10}PARTS: \$\{\{ needs\.e2e-parts\.result \}\}$/m);
  assert.match(gate, /^ {10}test "\$PARTS" = "success"$/m);
  assert.deepEqual(jobNames(wf).filter((n) => /^e2e/.test(n)), ['e2e']);
});

test('a part that did not succeed never counts as a run of the heavy tests', () => {
  const run = (suite, id, name, conclusion = 'success') => ({ id, name, conclusion, check_suite: { id: suite } });
  const draft = [run(1, 1, HEAVY_DEFERRED_JOB), run(1, 2, 'e2e ${{ matrix.part }}', 'skipped'), run(1, 3, 'e2e', 'skipped')];
  const full = (part) => [run(2, 11, HEAVY_DEFERRED_JOB, 'skipped'), run(2, 12, 'api'), run(2, 13, 'e2e part 1/2'), run(2, 14, 'e2e part 2/2', part)];
  assert.equal(heavyState([...draft, ...full('success')]), 'ran');
  for (const bad of ['failure', 'cancelled']) assert.equal(heavyState([...draft, ...full(bad)]), 'unfinished', bad);
  // the draft's unexpanded skip is left out once the parts have run
  assert.deepEqual(withoutDraftSkips([...draft, ...full('success')]).filter((r) => r.conclusion === 'skipped').map((r) => r.id), [11]);
});

test('the recorded times and the splitter run the tests they balance', () => {
  for (const f of ['tools/test-balance/index.mjs', 'apps/web/e2e/spec-seconds.json']) {
    assert.equal(jobsToRun(files(f)).e2e, true, f);
    assert.equal(e2eMainNeeded([f]), true, f);
  }
  for (const f of ['tools/test-balance/index.mjs', 'apps/api/test/file-seconds.json']) {
    assert.equal(jobsToRun(files(f)).api, true, f);
    assert.equal(apiIntegrationNeeded(files(f)), true, f);
  }
});
