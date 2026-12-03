// Створено: 2026-12-03
// The two places of the release keys (hand-off PR (6)) that relkeys.test.mjs does not reach: the corpus reads a slice
// file with a key of docs/plans/releases.md, and the report adds a key column only when a requirement uses that key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { corpus, req, readme } from './helpers.mjs';
import { runChecks } from '../lib/run.mjs';
import { renderReport } from '../lib/report.mjs';

const facts = () => JSON.parse(fs.readFileSync(new URL('../facts.json', import.meta.url), 'utf8'));

test('corpus: a slice file named by a release key is a slice of that key; poc stays PoC; an unknown key is no slice', () => {
  const c = corpus({ 'bud/BUD-16.accounts.md': '# x', 'bud/BUD-16.capital-1.md': '# x', 'bud/BUD-16.poc.md': '# x', 'bud/BUD-16.capital.md': '# x' });
  const of = (n) => c.docs.find((d) => d.name === n);
  assert.deepEqual([of('BUD-16.accounts.md').kind, of('BUD-16.accounts.md').release], ['slice', 'accounts']);
  assert.deepEqual([of('BUD-16.capital-1.md').kind, of('BUD-16.capital-1.md').release], ['slice', 'capital-1']);
  assert.deepEqual([of('BUD-16.poc.md').kind, of('BUD-16.poc.md').release], ['slice', 'PoC']);
  assert.notEqual(of('BUD-16.capital.md').kind, 'slice');
});

test('report: a key column appears only when a requirement has that key as main release, after the old values', () => {
  const render = (rel) => {
    const c = corpus({ 'bud/README.md': readme('BUD', [['BUD-01', 'Назва', rel]]), 'bud/BUD-01.md': req('BUD-01', { release: `**Реліз:** ${rel} · **Пріоритет:** M` }) });
    const result = runChecks(c, facts());
    const md = renderReport({ corpus: c, result, findings: result.findings, stale: [], baselineSize: 0, factsSpec: facts(), command: 'test' });
    return md.split('\n').find((l) => l.startsWith('| Module | Files |'));
  };
  const withKey = render('accounts');
  assert.match(withKey, /\| v2 \| accounts \| invalid \| n\/a \|$/);
  assert.doesNotMatch(withKey, /\| (poc|budget|vault) \|/);
  assert.doesNotMatch(render('MVP'), /accounts/);
});
