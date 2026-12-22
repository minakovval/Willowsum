// sec2232: the daily check reads every attempt (`filter=all`). «Re-run all jobs» of the draft's own workflow run after
// «Ready for review» skips the marker at once; a merge before its heavy tests ran is still a merge without them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HEAVY_DEFERRED_JOB as MARK, heavyState } from '../lib/ci-paths.mjs';
import { evaluate } from '../lib/daily.mjs';

const HEAD = 'a'.repeat(40);
const REQUIRED = ['requirements', 'changes', 'web', 'traceability', 'secrets', 'security', 'local-env', 'api', 'infra', 'e2e'];
const at = (time) => `2026-12-22T${time}:00Z`;
const run = (id, name, conclusion, started, completed, suite = 1) => ({ id, name, app: 'github-actions', check_suite: { id: suite }, status: 'completed', conclusion, started_at: at(started), completed_at: at(completed) });
const quick = (id, started, completed) => REQUIRED.filter((n) => n !== 'e2e').map((n, i) => run(id + i, n, 'success', started, completed));
const draft = [...quick(100, '09:00', '09:10'), run(120, MARK, 'success', '09:01', '09:01'), run(121, 'e2e', 'skipped', '09:01', '09:01'), run(122, 'api ${{ matrix.part }}', 'skipped', '09:01', '09:01')];
const marker = run(220, MARK, 'skipped', '09:51', '09:51');
const ci = (checkRuns) => evaluate({
  now: at('12:00'), window: { since: at('00:00'), until: at('12:00') }, owner: 'repo-owner', main: { name: 'main', head: 'c'.repeat(40) }, activities: [], commits: [], branches: [],
  pulls: [{ number: 90, title: 'CICD-01: x', merged_at: at('10:00'), base_ref: 'main', head_sha: HEAD, head_date: at('08:00'), merge_commit_sha: 'c'.repeat(40), labels: [], files: [{ filename: 'apps/web/src/App.tsx', status: 'modified' }], reviews: [], comments: [], checkRuns, requiredJobs: REQUIRED }],
}).findings.filter((f) => /^CI /.test(f.message)).map((f) => f.message);

test('sec2232: a merge while the re-run of the draft run still waited for e2e is a violation', () => {
  for (const conclusion of ['success', 'failure']) assert.match(ci([...draft, marker, run(221, 'e2e', conclusion, '10:05', '10:25')])[0] ?? '', /важкі тести відкладено/);
  assert.deepEqual(ci([...draft, marker, run(221, 'e2e', 'success', '09:52', '09:58')]), []);
});

test('sec2232: an older attempt that put the tests off needs a green heavy job after it', () => {
  assert.equal(heavyState([...draft, marker]), 'unfinished');
  assert.equal(heavyState([...draft, marker, run(221, 'e2e', 'failure', '09:52', '09:58')]), 'unfinished');
  // back to a draft after a full run: the newest run that put them off decides, whatever its last attempt says
  const full = [run(320, MARK, 'skipped', '09:20', '09:20', 2), run(321, 'e2e', 'success', '09:20', '09:40', 2), run(322, 'api', 'success', '09:40', '09:40', 2)];
  const back = [run(420, MARK, 'success', '09:45', '09:45', 3), run(520, MARK, 'skipped', '09:51', '09:51', 3)];
  assert.equal(heavyState([...draft, ...full, ...back]), 'unfinished');
  assert.equal(heavyState([...draft, ...full, ...back, run(521, 'e2e', 'success', '09:52', '09:58', 3), run(522, 'api', 'success', '09:58', '09:59', 3)]), 'ran');
});
