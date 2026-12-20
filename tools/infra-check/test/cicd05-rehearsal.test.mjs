// Release cloud C5f (CICD-05@cloud FR 4, FR 5, FR 6; NFR-11@beta FR 1; acceptance scenarios 3 and 4 of release cloud):
// the rehearsal of a release and of a rollback in CI, on a production-shaped environment built inside the runner
// (lib/rehearsal.mjs: the real delivery script, two API slots, a proxy, a client sending requests all the time; no
// staging, no cloud). The time of the rollback is recorded in the step summary and must stay within 5 minutes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import { RELEASES, createRehearsal } from '../lib/rehearsal.mjs';

const { v1, v2 } = RELEASES;
const ROLLBACK_LIMIT_S = 300; // CICD-05 criterion «Час відкату на попередню версію ≤ 5 хв»
const JOURNAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z action=(release|rollback) tag=[0-9a-f]{7} digest=(sha256:[0-9a-f]{64}|-) previous=([0-9a-f]{7}|-) restore=\S+ smoke=(ok|failed|-) seconds=\d+ result=.+$/;

let env;
before(async () => { env = await createRehearsal(); });
after(async () => { await env.close(); });

test('CICD-05@cloud FR 4 scenario 3: the first release and a new release — the version of /health/live follows the release, smoke ok, the journal names it, no request is lost', async () => {
  const first = await env.run({ tag: v1.tag, digest: v1.digest });
  assert.equal(first.status, 0, first.err + env.log());
  const live1 = await env.get();
  assert.equal(live1.version, v1.version);
  assert.equal(live1.commit, v1.commit);

  const second = await env.run({ tag: v2.tag, digest: v2.digest });
  assert.equal(second.status, 0, second.err + env.log());
  assert.ok(second.sent > 0);
  assert.deepEqual(second.errors, [], `0 lost requests during the release (${second.sent} sent)`);
  const live2 = await env.get();
  assert.equal(live2.version, v2.version, 'the deployed API names the released version');
  assert.ok(live2.commit.startsWith(v2.tag), 'and its commit, the one the approval named');
  assert.match(second.lastJournal, JOURNAL);
  assert.match(second.lastJournal, new RegExp(`action=release tag=${v2.tag} digest=${v2.digest} previous=${v1.tag} restore=willowsum-${v2.tag}-\\S+ smoke=ok seconds=\\d+ result=ok$`));
  assert.match(env.file('data/schema'), /migrated by .*@sha256:0b/, 'the migrations ran in the new image before the switch');
  assert.match(env.log(), /systemd-run .*willowsum-watch .*watch abcdef0/, 'the 5xx watch started after the release');
});

test('CICD-05@cloud FR 5, FR 6 scenario 4 and NFR-11@beta FR 1: the rollback brings the previous version back within 5 minutes, the data and the schema are untouched, the time is recorded', async () => {
  const schemaBefore = env.file('data/schema');
  const rollback = await env.run({ action: 'rollback', tag: v1.tag });
  assert.equal(rollback.status, 0, rollback.err + env.log());
  assert.deepEqual(rollback.errors, [], `0 lost requests during the rollback (${rollback.sent} sent)`);
  const live = await env.get();
  assert.equal(live.version, v1.version, 'the previous version is back');
  assert.equal(live.commit, v1.commit);
  assert.equal(env.file('data/record'), 'one synthetic record\n', 'the data is whole');
  assert.equal(env.file('data/schema'), schemaBefore, 'no migration and no schema rollback');
  assert.match(rollback.lastJournal, JOURNAL);
  assert.match(rollback.lastJournal, new RegExp(`action=rollback tag=${v1.tag} digest=${v1.digest} previous=${v2.tag} restore=- smoke=ok seconds=\\d+ result=ok$`));
  // The time of the rollback: the run itself plus the pauses the real run makes (the sleeps the fake only adds up).
  const seconds = Math.round(rollback.modelledSeconds * 10) / 10;
  const line = `Rollback rehearsal (CI, production-shaped environment): ${seconds} s, limit ${ROLLBACK_LIMIT_S} s (run ${rollback.wallSeconds.toFixed(1)} s + pauses ${rollback.sleepSeconds} s); journal: ${rollback.lastJournal}`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  assert.ok(rollback.modelledSeconds <= ROLLBACK_LIMIT_S, line);
});

test('CICD-05@cloud FR 5: after one rollback there is no second one; a refused rollback changes nothing', async () => {
  const before = { route: env.route(), current: env.file('app/current') };
  const again = await env.run({ action: 'rollback', tag: v2.tag });
  assert.equal(again.status, 1);
  assert.match(again.lastJournal, /result=refused: no release to go back to/);
  assert.equal(env.route(), before.route);
  assert.equal(env.file('app/current'), before.current);
  assert.equal((await env.get()).version, v1.version);
});

test('CICD-05@cloud FR 4 scenario 3: a release that fails its smoke test goes back by itself — the previous version serves again, the failed one is stopped, nothing is lost', async () => {
  const failed = await env.run({ tag: v2.tag, digest: v2.digest, env: { FAIL_SMOKE: '1' } });
  assert.equal(failed.status, 1);
  assert.deepEqual(failed.errors, [], 'the old slot serves until the way back is done');
  assert.match(failed.lastJournal, /smoke=failed .*result=failed: smoke, back to abc1234$/);
  assert.equal((await env.get()).version, v1.version);
  assert.equal(env.file('app/current').split(' ')[0], v1.tag, 'the live release stays the previous one');
});

test('CICD-05@cloud FR 4 follow-up of C5e: when the way back fails too (the old slot never gets «готовий»), nothing serves the failed image — the proxy answers 503', async () => {
  const failed = await env.run({ tag: v2.tag, digest: v2.digest, env: { FAIL_SMOKE: '1', BREAK_OLD_SLOT: '1' } });
  assert.equal(failed.status, 1);
  assert.match(failed.lastJournal, /smoke=failed .*result=failed: smoke, previous release not ready; not served \(503\)$/);
  assert.equal((await env.get()).status, 503, 'the failed image is not served');
  assert.match(env.log(), /ALERT release abcdef0 failed: smoke and previous release not ready/);
});
