// Security review of PR #1545: a «Технічне рішення» line counts only a review that merge-ready would count
// (ADR-0008: submitted reviews from the repo owner's account; no known owner → none, fail closed).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as lines from '../lib/decision-lines.mjs';

const TECH = 'Технічне рішення (2026-12-11; схвалено незалежним рецензентом, review 777): x; y.';
const review = (id, login, state = 'COMMENTED') => ({ id, user: { login }, state });

test('sec1545: only submitted reviews from the repo owner account are counted for a technical decision', () => {
  assert.equal(typeof lines.countedReviewIds, 'function');
  const ids = lines.countedReviewIds([review(777, 'someone-else'), review(778, 'owner', 'DISMISSED'), review(779, 'owner', 'PENDING'), review(780, 'owner')], 'owner');
  assert.deepEqual([...ids], ['780']);
  assert.match(lines.decisionProblems(TECH, { reviewIds: ids }).join(''), /review 777, but it is not a review on this PR/);
  assert.deepEqual(lines.decisionProblems(TECH.replace('777', '780'), { reviewIds: ids }), []);
});

test('sec1545: no known repo owner counts no review (fail closed)', () => {
  assert.equal(lines.countedReviewIds([review(780, 'owner')], undefined).size, 0);
  assert.equal(lines.countedReviewIds(undefined, 'owner').size, 0);
});
