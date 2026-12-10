// Security review #1330: the e2e specs and their harness read two repository tools — the synthetic family
// (apps/web/e2e/acc-poc-support.ts runs tools/synthetic/family.ts) and the cluster lock
// (apps/api/test/e2e-support.ts imports tools/test-guards/cluster-lock.mjs). A change there must not skip «e2e on main».
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { e2eMainNeeded } from '../lib/ci-paths.mjs';

test('sec1330: tools the e2e reads (synthetic data, test guards) need e2e on main', () => {
  for (const f of ['tools/synthetic/family.ts', 'tools/synthetic/src/family/index.ts', 'tools/test-guards/cluster-lock.mjs']) {
    assert.equal(e2eMainNeeded([f]), true, f);
  }
  assert.equal(e2eMainNeeded(['tools/req-check/index.mjs']), false);
});
