// Створено: 2026-12-03
// The release keys of docs/plans/releases.md next to the old release values (hand-off PR (6)): the migration script
// (migrate-releases.mjs) runs on a tree that still has the old values and leaves one with keys, and req-check reads both.
// One test per place: config (RELEASES, SLICE_FILE_RE, SLICE_FILE_KEYS_RE, REF_RE.slice, releaseIndex), source (parseTag),
// fingerprints (KEY_RE, compareKeys, hashes unchanged); a card on a release key (viewReleases, releasesOf).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RELEASES, SLICE_FILE_RE, SLICE_FILE_KEYS_RE, REF_RE, releaseIndex, PLAN_RELEASE_KEYS } from '../lib/config.mjs';
import { readReleasePlan } from '../lib/release-plan.mjs';
import { parseTag, splitTag, viewReleases, viewFileName } from '../lib/source.mjs';
import { releasesOf } from '../lib/links.mjs';
import { mainRelease } from '../lib/release.mjs';
import { parseItemKey, compareKeys, hashItem, renderFingerprints } from '../lib/fingerprints.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname;

test('config: PLAN_RELEASE_KEYS is the key column of docs/plans/releases.md, in its order', () => {
  assert.deepEqual(PLAN_RELEASE_KEYS, readReleasePlan(ROOT));
});

test('config RELEASES: a «Реліз:» value may be a key; the old values stay valid', () => {
  for (const k of PLAN_RELEASE_KEYS) assert.ok(RELEASES.includes(k), k);
  for (const r of ['PoC v2', 'PoC', 'v1-mobile', 'MVP', 'Сейф', 'v1', 'v2']) assert.ok(RELEASES.includes(r), r);
  assert.equal(mainRelease('capital-1'), 'capital-1');
  assert.equal(mainRelease('web-mobile (лише ширини)'), 'web-mobile');
  assert.equal(mainRelease('PoC v2'), 'PoC v2');
  assert.equal(mainRelease('capital'), null);
});

test('config SLICE_FILE_KEYS_RE: BUD-16.accounts.md and BUD-16.capital-1.md next to BUD-16.poc-v2.md; SLICE_FILE_RE keeps the old keys only (the migration script tells renamed files by it)', () => {
  for (const [n, k] of [['BUD-16.accounts.md', 'accounts'], ['BUD-16.capital-1.md', 'capital-1'], ['BUD-16.ocr-rtl-cjk.md', 'ocr-rtl-cjk'], ['BUD-16.poc-v2.md', 'poc-v2'], ['BUD-16.poc.md', 'poc']]) {
    assert.equal(SLICE_FILE_KEYS_RE.exec(n)?.[2], k, n);
    assert.equal(SLICE_FILE_RE.exec(n)?.[2], ['poc', 'poc-v2'].includes(k) ? k : undefined, n);
  }
  assert.equal(SLICE_FILE_KEYS_RE.exec('BUD-16.capital.md'), null);
  assert.equal(SLICE_FILE_KEYS_RE.exec('BUD-16.nonsense.md'), null);
});

test('config REF_RE.slice: ID@key and ID@old value', () => {
  assert.deepEqual(REF_RE.slice.exec('BUD-16@accounts')?.slice(1), ['BUD-16', 'accounts']);
  assert.deepEqual(REF_RE.slice.exec('BUD-16@poc')?.slice(1), ['BUD-16', 'poc']);
  assert.deepEqual(REF_RE.slice.exec('BUD-16@PoC v2')?.slice(1), ['BUD-16', 'PoC v2']);
  assert.equal(REF_RE.slice.exec('BUD-16@capital'), null);
});

test('config releaseIndex: keys in the order of releases.md; poc is PoC; old values keep their index', () => {
  assert.equal(releaseIndex('PoC'), 0);
  assert.equal(releaseIndex('Сейф'), releaseIndex('MVP'));
  assert.equal(releaseIndex('poc'), 0);
  const order = PLAN_RELEASE_KEYS.map(releaseIndex);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.equal(new Set(order).size, order.length);
  assert.ok(releaseIndex('accounts') > 0 && releaseIndex('vault') < releaseIndex('mobile-apps'));
  assert.equal(releaseIndex('nonsense'), -1);
});

test('config: the analytics release (owner, 2026-12-03) is a key between cloud and beta — index, slice file, tag', () => {
  assert.ok(releaseIndex('cloud') < releaseIndex('analytics') && releaseIndex('analytics') < releaseIndex('beta'));
  assert.equal(SLICE_FILE_KEYS_RE.exec('ANL-01.analytics.md')?.[2], 'analytics');
  assert.deepEqual(REF_RE.slice.exec('ANL-01@analytics')?.slice(1), ['ANL-01', 'analytics']);
  assert.deepEqual(parseTag('лише analytics'), ['analytics']);
  assert.deepEqual(parseTag('capital-5…beta'), ['capital-5', 'analytics', 'beta']);
});

test('a card on a release key: «Зрізи» and the release line name the key (ANL-01@analytics); old values keep working', () => {
  assert.deepEqual(viewReleases('ANL-01', ['- Зрізи: ANL-01@analytics']), ['analytics']);
  assert.deepEqual(viewReleases('SUP-01', ['- Зрізи: SUP-01@PoC v2, SUP-01@MVP']), ['PoC v2', 'MVP']);
  assert.deepEqual(viewReleases('ANL-01', ['- Зрізи: ANL-01@capital']), []);
  assert.deepEqual(viewReleases('ANL-01', ['- Зрізи: ANL-01@poc']), ['poc']); // relkeys-2 (#1019): `poc` is a key
  assert.equal(viewFileName('ANL-01', 'poc'), 'ANL-01.poc.md'); // no ANL-01.undefined.md view
  assert.deepEqual(releasesOf('poc').releases, ['PoC']); // relkeys-2: `poc` is read as «PoC»
  assert.deepEqual(releasesOf('analytics').releases, ['analytics']);
  assert.deepEqual(releasesOf('MVP (a; b); v1 (c)').releases, ['MVP', 'v1']);
  assert.deepEqual(releasesOf('capital').releases, []);
});

test('source parseTag: key tags — one key, a range with … or –, «лише», lists; the order is releases.md', () => {
  assert.deepEqual(parseTag('лише poc'), ['poc']);
  assert.deepEqual(parseTag('budget…web-mobile'), ['budget', 'family', 'shop-orders', 'web-mobile']);
  assert.deepEqual(parseTag('budget–web-mobile'), ['budget', 'family', 'shop-orders', 'web-mobile']);
  assert.deepEqual(parseTag('лише accounts, ds…screens'), ['accounts', 'ds', 'screens']);
  assert.deepEqual(parseTag('languages'), ['languages']);
  assert.deepEqual(parseTag('open-api'), ['open-api', 'languages']);
  assert.deepEqual(parseTag('vault…mobile-apps'), ['vault', 'billing-2', 'mobile-apps']); // 2026-12-17: billing-2 before mobile-apps (owner, question 3а)
  assert.equal(parseTag('web-mobile…budget'), null);
  assert.equal(parseTag('capital'), null);
  assert.equal(parseTag('PoC, accounts'), null, 'old values and keys do not mix in one tag');
  // old tags unchanged
  assert.deepEqual(parseTag('PoC v2'), ['PoC v2', 'MVP', 'v1-mobile', 'v1', 'v2']);
  assert.deepEqual(parseTag('лише PoC, MVP–v1'), ['PoC', 'MVP', 'v1-mobile', 'v1']);
});

test('fingerprints: item keys with a release key are parsed and sorted by releases.md; old keys still are', () => {
  assert.deepEqual(parseItemKey('accounts/FR 3'), { release: 'accounts', kind: 'FR', n: 3 });
  assert.deepEqual(parseItemKey('capital-1/AC2'), { release: 'capital-1', kind: 'AC', n: 2 });
  assert.deepEqual(parseItemKey('PoC v2/EC 1'), { release: 'PoC v2', kind: 'EC', n: 1 });
  assert.equal(parseItemKey('capital/FR 3'), null);
  const keys = ['vault/FR 1', 'accounts/EC 1', 'poc/AC 2', 'accounts/FR 2', 'poc/FR 1', 'accounts/FR 1'];
  assert.deepEqual([...keys].sort(compareKeys), ['poc/FR 1', 'poc/AC 2', 'accounts/FR 1', 'accounts/FR 2', 'accounts/EC 1', 'vault/FR 1']);
  assert.deepEqual(['MVP/FR 1', 'PoC v2/FR 1', 'PoC/FR 1'].sort(compareKeys), ['PoC/FR 1', 'PoC v2/FR 1', 'MVP/FR 1']);
  assert.equal(renderFingerprints(new Map([['accounts/FR 1', 'a'.repeat(16)], ['poc/FR 1', 'b'.repeat(16)]])), `{\n  "poc/FR 1": "${'b'.repeat(16)}",\n  "accounts/FR 1": "${'a'.repeat(16)}"\n}\n`);
});

test('fingerprints: the hash of an item text does not depend on release keys (pinned values of existing items)', () => {
  assert.equal(hashItem(['1. Перша вимога.']), '7669497ace9206cc');
  assert.equal(hashItem(['- Друга вимога', '  з продовженням.']), 'e251621b6521c88f');
});

test('source splitTag: a malformed key tag on a plain line is source-tag-invalid, a bracket that is no tag stays text; the error names key tags', async () => {
  for (const bad of ['web-mobile…budget', 'budgetx', 'лише vault budget']) assert.equal(splitTag(`[${bad}] Текст`).bad, bad, bad);
  assert.equal(splitTag('[accounts] Текст').bad, null);
  assert.equal(splitTag('[budget…web-mobile] Текст').bad, null);
  assert.equal(splitTag('[див. «Реліз» vault] Текст').bad, null);
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync(new URL('../lib/checks/source.mjs', import.meta.url), 'utf8'), /release keys is \[accounts\]/);
});
