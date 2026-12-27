import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { E2E_ACCEPTANCE, E2E_LOAD, e2ePart, e2ePartSpecs, listFiles, splitFiles } from '../index.mjs';

const seconds = { a: 100, b: 60, c: 50, d: 10, stale: 999 };
const files = ['a', 'b', 'c', 'd', 'new'];

test('parts are disjoint, hold every file (unknown ones too) and ignore stale recorded names', () => {
  const parts = splitFiles(files, seconds, 2);
  assert.deepEqual(parts.flat().sort(), [...files].sort());
  assert.equal(new Set(parts.flat()).size, files.length);
});

test('longest first onto the least loaded part; an unknown file has the median time', () => {
  // weights: a 100, b 60, new 55 (median of 100, 60, 50, 10), c 50, d 10.
  assert.deepEqual(splitFiles(files, seconds, 2), [['a', 'c'], ['b', 'new', 'd']]);
});

test('the split does not depend on the order of the input; ties go by name', () => {
  assert.deepEqual(splitFiles([...files].reverse(), seconds, 2), splitFiles(files, seconds, 2));
  assert.deepEqual(splitFiles(['z', 'y', 'x'], {}, 2), [['x', 'z'], ['y']]);
});

test('a part that starts loaded gets less', () => {
  assert.deepEqual(splitFiles(['a', 'b', 'c'], seconds, 2, [0, 500]), [['a', 'b', 'c'], []]);
});

test('WS_E2E_PART: unset and 1/1 are the whole suite, anything unknown throws', () => {
  for (const whole of [undefined, '', '1/1']) assert.equal(e2ePart(whole), null);
  assert.deepEqual(e2ePart('1/2'), { index: 1, count: 2 });
  assert.deepEqual(e2ePart('2/2'), { index: 2, count: 2 });
  for (const bad of ['0/2', '3/2', '1/3', '2', '1/2 ', 'all']) assert.throws(() => e2ePart(bad), /WS_E2E_PART/);
});

test('the two e2e parts over the real specs are disjoint and together the whole suite', () => {
  const e2e = fileURLToPath(new URL('../../../apps/web/e2e', import.meta.url));
  const specs = listFiles(e2e, '.spec.ts');
  const recorded = JSON.parse(fs.readFileSync(path.join(e2e, 'spec-seconds.json'), 'utf8'));
  const [first, last] = [1, 2].map((index) => e2ePartSpecs(specs, recorded, { index, count: 2 }));
  const serial = specs.filter((f) => E2E_ACCEPTANCE.test(f) || E2E_LOAD.test(f));

  assert.ok(specs.length > 100 && serial.length > 0);
  assert.ok(first.specs.length > 0 && last.specs.length > 0);
  assert.equal(first.serial, false);
  assert.equal(last.serial, true, 'the serial projects run in the last part only');
  const all = [...first.specs, ...last.specs, ...serial];
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual(all.sort(), specs);
});
