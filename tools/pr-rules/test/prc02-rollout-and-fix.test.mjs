import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANTHROPIC_NOREPLY_DOMAIN, checkCommits, serviceEmail } from '../lib/commit-trailers.mjs';

const AGENT_EMAIL = serviceEmail(ANTHROPIC_NOREPLY_DOMAIN);
const S = 'Claude-Session: https://claude.ai/code/session_x';
const agent = { authorEmail: AGENT_EMAIL, committerName: 'Claude', committerEmail: AGENT_EMAIL, parents: ['p'], subject: 's' };
const bad = 'S\n\nCo-Authored-By: Claude Opus 5.5 <' + AGENT_EMAIL + '>\n' + S + '\n';
const ok = (extra = '') => `S\n\n${extra}\nCo-Authored-By: Claude Opus\n${S}\n`;
const c = (sha, body, committerDate) => ({ ...agent, sha, body, committerDate });
test('before the cutoff a bad commit is skipped; after it, checked', () => {
  const r = checkCommits([c('a'.repeat(40), bad, '2026-12-01T10:00:00Z'), c('b'.repeat(40), bad, '2026-12-13T10:00:00Z')], 'minakovval', '2026-12-12T00:00:00Z');
  assert.equal(r.failures.length, 1); assert.equal(r.failures[0].sha, 'b'.repeat(40));
  assert.ok(r.skipped.some((s) => s.kind === 'skip-before-rollout'));
});
test('a later valid commit with Trailer-Fix waives the bad one; earlier, self, invalid or unrelated do not', () => {
  const d = '2026-12-13T10:00:00Z', B = 'b'.repeat(40);
  const run = (cs) => checkCommits(cs, 'minakovval', '2026-12-12T00:00:00Z').failures.length;
  assert.equal(run([c(B, bad, d), c('c'.repeat(40), ok(`Trailer-Fix: ${B.slice(0, 12)}\n`), d)]), 0);
  assert.equal(run([c('c'.repeat(40), ok(`Trailer-Fix: ${B}\n`), d), c(B, bad, d)]), 1); // fix came first
  assert.equal(run([c(B, bad, d), c('c'.repeat(40), `S\n\nTrailer-Fix: ${B}\n\nCo-Authored-By: Claude Opus 5\n${S}\n`, d)]), 2); // fixer invalid
  assert.equal(run([c(B, bad, d), c('c'.repeat(40), ok('Trailer-Fix: deadbeef\n'), d)]), 1);
});
