import assert from 'node:assert/strict';
import test from 'node:test';
import { secondsFrom } from '../times.mjs';

const stamp = '2026-12-26T10:00:00.0000000Z ';

test('Playwright list lines add up per spec, vitest file lines per file; keys are sorted whole seconds', () => {
  const playwright = [
    '  \x1b[32m✓\x1b[39m   2 [chromium] › e2e/b.spec.ts:38:3 › title (3.8s)',
    '  ✓   3 [chromium] › e2e/b.spec.ts:50:3 › another (700ms)',
    '  ✘   4 [chromium-load] › e2e/a.load.spec.ts:9:1 › slow (1.5m)',
    'Running 3 tests using 2 workers',
  ];
  const vitest = [
    ' \x1b[32m✓\x1b[39m test/x.it.test.ts \x1b[2m(\x1b[22m39 tests\x1b[2m)\x1b[22m 93142\x1b[2mms\x1b[22m',
    ' ❯ src/modules/m/y.it.test.ts (2 tests | 1 failed) 1600ms',
    '   ✓ a single test inside a file 900ms',
  ];
  const got = secondsFrom([playwright.map((l) => stamp + l).join('\r\n'), vitest.join('\n')]);
  assert.deepEqual(Object.entries(got), [
    ['a.load.spec.ts', 90],
    ['b.spec.ts', 5],
    ['src/modules/m/y.it.test.ts', 2],
    ['test/x.it.test.ts', 93],
  ]);
});
