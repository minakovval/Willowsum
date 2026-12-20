// Security review of #2078 (C5e part 1): the way back after a failed smoke test must put the previous release's image
// in the slot it routes to. After an interrupted run (Run Command timeout, or a way back that failed half-way) the
// proxy route names a slot that runs an image that never passed its smoke test, while `current` still names the
// release before it; routing back to that slot as it is serves the untested image and journals «back to <previous>».
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OLD, REPO, at, release } from '../lib/release-harness.mjs';

const SMOKE = /run --rm --no-deps -T smoke scripts\/smoke\.ts http:\/\/api-([ab]):8080 [0-9a-f]{7}$/;

test('CICD-05@cloud FR 4: a failed smoke test brings the old slot back to the previous release image, «готовий», before the route goes to it', () => {
  // The route names b (left by an interrupted run), `current` names abc1234: b may run another image than abc1234.
  const r = release({ slot: 'b', env: { FAIL_SMOKE: '1' } });
  assert.equal(r.status, 1, r.log);
  const smoke = at(r.lines, SMOKE);
  const up = r.lines.findIndex((l, i) => i > smoke && /up -d --no-deps api-b$/.test(l));
  const ready = r.lines.findIndex((l, i) => i > up && /Health\.Status\}\} cid-api-b$/.test(l));
  const back = r.lines.findIndex((l, i) => i > smoke && /^route: api-b$/.test(l));
  assert.ok(up > smoke && ready > up && back > ready, `old slot (re)started on its image and ready before the route back\n${r.log}`);
  assert.match(r.env, new RegExp(`^WS_API_IMAGE_B=${REPO}@${OLD}$`, 'm'), 'the old slot is set to the previous release');
  assert.match(r.lines.at(-1), /^RECORD failed: smoke, back to abc1234 /);
});
