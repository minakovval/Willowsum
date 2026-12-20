// Створено: 2026-12-20 · Оновлено: 2026-12-20
// C14a (NFR-18, CICD-08): the ZAP workflow and its doc. Here, not in tools/release-build, because the heavy jobs read nothing under docs/.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const wf = read('.github/workflows/zap-scan.yml');
const code = wf.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

test('NFR-18@beta criterion «Безпека» C14a: the scan is manual on main only and never starts from a PR, push or schedule', () => {
  assert.match(code, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(code, /^  (pull_request|pull_request_target|push|schedule|workflow_run|workflow_call):/m);
  assert.match(code, /github\.ref == 'refs\/heads\/main'/);
  assert.match(code, /vars\.ZAP_SCAN_ENABLED == 'true'/);
  assert.match(code, /GITHUB_TRIGGERING_ACTOR" == "\$GITHUB_REPOSITORY_OWNER"/);
  assert.doesNotMatch(code, /inputs\.(target|url)/, 'the address never comes from an input');
  assert.doesNotMatch(code, /secrets\./);
});

test('NFR-18@beta criterion «Безпека» C14a: every action is pinned by commit and the ZAP image by version and digest', () => {
  for (const m of code.matchAll(/uses: (\S+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, m[1]);
  assert.match(code, /ZAP_IMAGE: ghcr\.io\/zaproxy\/zaproxy:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}/);
});

test('NFR-18@beta criterion «Безпека» C14a (CICD-08@cloud п. 2 stays open): the raw report is deleted before the upload, only the sanitised copy is published and the log shows no example URLs', () => {
  const rm = code.indexOf('rm -rf "$RUNNER_TEMP/zap"');
  assert.ok(rm > 0 && rm < code.indexOf('upload-artifact'));
  assert.match(code, /zap-baseline\.py -t "\$ZAP_ORIGIN" [^\n]*-s\b[^\n]*>"\$RUNNER_TEMP\/zap\/console\.log" 2>&1/);
  assert.doesNotMatch(code, /-t "\$ZAP_TARGET_URL"/, 'the scan uses the checked origin');
  assert.match(code, /path: \$\{\{ runner\.temp \}\}\/zap-report\.json/);
});

test('NFR-18@beta criterion «Безпека» C14a: the doc names the trigger, the threshold, the exceptions and Cloudflare Access', () => {
  const doc = read('docs/ops/zap-scan.md');
  assert.match(doc, /ZAP_SCAN_ENABLED/);
  assert.match(doc, /ZAP_TARGET_URL/);
  assert.match(doc, /High і вище/);
  assert.match(doc, /90 днів/);
  assert.match(doc, /access_enabled = false/);
  assert.match(doc, /C9a, C9b/);
});
