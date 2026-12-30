// Створено: 2026-12-18
// plan-release §4a, plan-wave §5 item 1 (the first line of a wave plan): every wave plan from wave 7 on names its release key
// after «реліз» or «позначка» and that release has a card, so the release gate sees it; wave 12 and the batches
// 22–24 (owner, 2026-12-30) are outside a release.
// Run: node --test tools/pr-rules
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { waveRelease } from '../lib/release-gate.mjs';

const PLANS = join(import.meta.dirname, '../../../docs/plans');
const OUTSIDE_RELEASE = new Set([12, 22, 23, 24]);
// The first part of release `screens` runs without a release card: owner, 2026-12-30,
// docs/decisions/log/2026-12-30-owner-screens-without-card.md. This wave only; the rest of the release needs its card.
const WITHOUT_CARD = new Set([21]);

describe('plan-release §4a: wave plans name their release for the gate', () => {
  const waves = readdirSync(PLANS)
    .map((f) => /^wave-(\d+)\.md$/.exec(f)?.[1])
    .filter(Boolean)
    .map(Number)
    .filter((n) => n >= 7 && !OUTSIDE_RELEASE.has(n) && !WITHOUT_CARD.has(n));
  for (const n of waves) {
    it(`wave-${n}.md names a release key that has a card`, () => {
      const key = waveRelease(readFileSync(join(PLANS, `wave-${n}.md`), 'utf8'));
      assert.ok(key, `wave-${n}.md: no «реліз <key>» or «позначка <key>» in the first line`);
      assert.ok(existsSync(join(PLANS, `release-${key}.md`)), `wave-${n}.md: docs/plans/release-${key}.md does not exist`);
    });
  }
});
