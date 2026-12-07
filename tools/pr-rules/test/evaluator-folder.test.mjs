// The evaluator's scenario folder (wave-4 row 4; owner decision 2026-12-04, item 2 а): the CI step that runs
// check:modules gets the PR's base and head, so the rule «a code PR never changes evaluator/» cannot be skipped
// silently, and a PR that touches evaluator/ always runs the api job.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { jobsToRun } from '../lib/ci-paths.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;
const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/pr-checks.yml'), 'utf8');

test('the check:modules step passes the PR base and head to the evaluator folder rule', () => {
  const step = /- name: Module boundaries[^\n]*\n((?: {8,}.*\n)*)/.exec(wf)?.[1] ?? '';
  assert.match(step, /run: pnpm --filter @willowsum\/api check:modules/);
  assert.match(step, /WS_EVALUATOR_DIFF_BASE: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(step, /WS_EVALUATOR_DIFF_HEAD: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
});

test('the api-parts job checks out the full history for the check:modules part', () => {
  assert.match(wf, /fetch-depth: \$\{\{ matrix\.part == 'checks' && '0' \|\| '1' \}\}/);
});

test('a PR that changes evaluator/ always runs the api job, alone or with documentation', () => {
  assert.equal(jobsToRun([{ filename: 'evaluator/README.md' }]).api, true);
  assert.equal(jobsToRun([{ filename: 'evaluator/a.spec.ts' }, { filename: 'AGENTS.md' }]).api, true);
  assert.equal(jobsToRun([{ filename: 'AGENTS.md' }], {}).api, false);
});

test('a change to the rules of the evaluator folder (evaluator/README.md) needs the owner decision; a scenario does not', async () => {
  const { ownerDecisionFiles } = await import('../lib/paths.mjs');
  assert.deepEqual(ownerDecisionFiles([{ filename: 'evaluator/README.md' }]), ['evaluator/README.md']);
  assert.deepEqual(ownerDecisionFiles([{ filename: 'evaluator/journeys/login.spec.ts' }]), []);
});

test('check:modules runs the evaluator folder rule on the process env and fails on its problems', () => {
  const script = fs.readFileSync(path.join(ROOT, 'apps/api/scripts/check-modules.ts'), 'utf8');
  assert.match(script, /import \{ runEvaluatorCheck \} from "\.\/lib\/evaluator-scenarios\.ts";/);
  assert.match(script, /= runEvaluatorCheck\(repoRoot, process\.env\);/);
  assert.match(script, /if \([^)]*evaluator\.problems\.length > 0\) process\.exit\(1\);/);
});
