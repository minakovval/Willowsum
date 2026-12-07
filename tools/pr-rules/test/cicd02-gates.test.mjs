// CICD-02@PoC FR 6: the property-test gate of tools/ci-gates/property-tests.mjs — red on violating synthetic file
// lists, green on a clean one and on this checkout. FR 5 (coverage) and FR 11 (translation keys) need the installed
// packages and are tested with vitest: apps/api/test/cicd02-coverage-gate.test.ts, apps/web/src/i18n/cicd02-fr11-gate.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missingAreas, propertyTestsByArea, repoFiles } from '../../ci-gates/property-tests.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;

const money = { path: 'packages/domain-kernel/src/money.property.test.ts', text: 'describe("Money laws (property tests)", () => {})' };
const journal = { path: 'apps/api/src/modules/ledger/domain/postings.test.ts', text: "describe('ARC-11 on random sequences (property tests)', () => {})" };
const shares = { path: 'apps/api/test/owner-shares.property.it.test.ts', text: 'it(`shares ≤ 100 % (property test)`, async () => {})' };
const CLEAN = [money, journal, shares];

test('CICD-02@PoC FR 6: a clean set — one running property test per area — passes', () => {
  assert.deepEqual(missingAreas(CLEAN), []);
});

test('CICD-02@PoC FR 6: a missing area fails (violating fixture: no property test for the owners\' shares)', () => {
  assert.deepEqual(missingAreas([money, journal]), ['ownership shares']);
  assert.deepEqual(missingAreas([]), ['money', 'journal of entries', 'ownership shares']);
});

test('CICD-02@PoC FR 6: a property test that is skipped, left to do or focused does not count', () => {
  // Built from parts so this file is not itself a disabled test for the FR 2 scan of cicd02-pipeline.test.mjs.
  const call = (fn, mod) => `${fn}.${mod}`;
  for (const text of [
    `${call('describe', 'skip')}("Money (property tests)", () => {})`,
    `describe("Money (property tests)", () => { ${call('it', 'todo')}("x") })`,
    `describe("Money (property tests)", () => { ${call('it', 'only')}("x", () => {}) })`,
    `${call('describe', 'skipIf')}(true)("Money (property tests)", () => {})`,
    `${'x'}describe("Money (property tests)", () => {})`,
  ]) {
    assert.deepEqual(missingAreas([{ ...money, text }, journal, shares]), ['money'], text);
  }
});

test('CICD-02@PoC FR 6: a file no suite runs, outside the area or without a property title does not count', () => {
  const cases = [
    { ...money, path: 'packages/domain-kernel/src/money.property.ts' }, // not a test file
    { ...money, path: 'apps/api/src/modules/accounts/s.s3.test.ts' }, // S3 suite, other area anyway
    { ...money, path: 'packages/domain-kernel/test/fixtures/money.test.ts' },
    { ...money, path: 'packages/ui/src/money.test.ts' },
    { ...money, path: 'apps/api/test/money.property.test.ts' }, // apps/api/test counts only for files named after an area
    { ...money, text: 'describe("Money laws", () => {}) // property tests' },
  ];
  for (const m of cases) assert.deepEqual(missingAreas([m, journal, shares]), ['money'], m.path);
});

test('CICD-02@PoC FR 6: this checkout has property tests for money, the journal of entries and the owners\' shares', () => {
  const found = propertyTestsByArea(repoFiles(ROOT));
  assert.deepEqual(
    Object.entries(found).filter(([, l]) => l.length === 0).map(([a]) => a),
    [],
    JSON.stringify(found),
  );
  assert.ok(found['money'].includes('packages/domain-kernel/src/money.property.test.ts'));
  assert.ok(found['journal of entries'].includes('apps/api/src/modules/ledger/domain/postings.test.ts'));
  assert.ok(found['ownership shares'].includes('apps/api/test/cicd02-owner-shares.property.it.test.ts'));
});
