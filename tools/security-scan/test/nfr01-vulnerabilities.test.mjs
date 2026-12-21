// NFR-01@poc FR 15: no open vulnerability of level critical or high at release — what stops one reaching main:
// the thresholds, the allowlist shape, and the job that runs on every pull request without a way round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BLOCKING_AUDIT_SEVERITIES, BLOCKING_SEMGREP_SEVERITIES, evaluateSca, validateAllowlist } from '../lib.mjs';

const root = new URL('../../../', import.meta.url);
const workflow = readFileSync(new URL('.github/workflows/pr-checks.yml', root), 'utf8');
const allowlist = JSON.parse(readFileSync(new URL('tools/security-scan/allowlist.json', root), 'utf8'));

const advisory = (severity, id) => ({
  github_advisory_id: id,
  module_name: 'left-pad',
  severity,
  title: `${severity} finding`,
  url: 'https://example.test/advisory',
  findings: [{ version: '1.0.0', paths: ['.>left-pad'] }],
});
const report = (...list) => ({ advisories: Object.fromEntries(list.map((a, i) => [String(i), a])) });
const none = { sast: [], sca: [] };

test('NFR-01@poc FR 15, NFR-01@poc AC1: critical and high block, moderate and low are only reported', () => {
  assert.deepEqual([...BLOCKING_AUDIT_SEVERITIES].sort(), ['critical', 'high']);
  assert.deepEqual([...BLOCKING_SEMGREP_SEVERITIES], ['ERROR']);
  const result = evaluateSca(
    report(
      advisory('critical', 'GHSA-aaaa-bbbb-cccc'),
      advisory('high', 'GHSA-dddd-eeee-ffff'),
      advisory('moderate', 'GHSA-gggg-hhhh-iiii'),
      advisory('low', 'GHSA-jjjj-kkkk-llll'),
    ),
    none,
  );
  assert.deepEqual(result.blocking.map((f) => f.severity).sort(), ['critical', 'high']);
  assert.deepEqual(result.reported.map((f) => f.severity).sort(), ['low', 'moderate']);
});

test('NFR-01@poc FR 15: a scanner that did not run is an error, never a pass', () => {
  for (const broken of [undefined, null, {}, { error: { code: 'ENOTFOUND', message: 'offline' } }]) {
    assert.equal(evaluateSca(broken, none).errors.length, 1);
  }
});

test('NFR-01@poc FR 15, NFR-01@poc AC1: the committed allowlist is well formed — every exception has an owner, a decision and a review date', () => {
  assert.deepEqual(validateAllowlist(allowlist, '2026-12-03'), []);
});

test('NFR-01@poc FR 15, NFR-01@poc AC1: the job `security` runs on every pull request, scans code and dependencies, and cannot be skipped by a condition or ignored', () => {
  const trigger = workflow.slice(workflow.indexOf('\non:'), workflow.indexOf('\npermissions:'));
  // Exactly GitHub's default types plus «Ready for review» (owner 2026-12-21, heavy tests once): no push is left out, no filter.
  assert.match(trigger, /^\non:\n {2}pull_request:\n {4}types: \[opened, synchronize, reopened, ready_for_review\](?: #.*)?\s*$/);
  assert.doesNotMatch(trigger, /paths|branches/);
  const job = workflow.slice(workflow.indexOf('\n  security:'), workflow.indexOf('\n  local-env:'));
  assert.match(job, /node tools\/security-scan\/index\.mjs sast/);
  assert.match(job, /node tools\/security-scan\/index\.mjs sca/);
  assert.doesNotMatch(job, /continue-on-error|\n\s+if:/);
});
