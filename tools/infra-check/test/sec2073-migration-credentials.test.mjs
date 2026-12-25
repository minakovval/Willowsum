// Security review of PR #2073 (CICD-05@cloud FR 2, FR 3): the migration role's connection (migrate.env, the database
// owner) reaches only the one-off `release` service; the API slots, the worker and the scheduler run with api.env only,
// so the running application never holds the owner's credentials (least privilege, ARC-03). One exception (#2190,
// ADR-0013): the worker alone reads worker.env, whose WS_ERASURE_ADMIN_URL lets the erasure roles log in for one run.
// Since #2266 the one-off `erasure` service reads migrate.env too: only the owner's hand starts it, after a restore.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const compose = fs.readFileSync(path.join(REPO_ROOT, 'infra/server/compose.app.yaml'), 'utf8')
  .split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const block = (name) => {
  const start = compose.search(new RegExp(`^ {2}${name}:$`, 'm'));
  assert.ok(start >= 0, `service ${name}`);
  const rest = compose.slice(start + 1);
  const end = rest.search(/^( {2}[a-z][\w-]*:|[a-z][\w-]*:)$/m);
  return end < 0 ? rest : rest.slice(0, end);
};

test('CICD-05@cloud FR 2: the migration role\'s connection is in the one-off release and erasure services only, never in the running application', () => {
  assert.equal([...compose.matchAll(/migrate\.env/g)].length, 2, 'migrate.env is named twice: by release and by erasure');
  assert.match(block('erasure'), /- path: \.\/migrate\.env\n\s+required: true/);
  for (const name of ['release', 'erasure']) assert.match(block(name), /profiles: \["release"\]\n\s+restart: "no"/, `${name} is one-off`);
  assert.match(block('release'), /- path: \.\/migrate\.env\n\s+required: true/);
  assert.doesNotMatch(block('release'), /api\.env/, 'the release steps do not get the application configuration');
  for (const role of ['api-a', 'api-b', 'scheduler'])
    assert.doesNotMatch(block(role), /env_file|migrate\.env/, `${role} keeps the env_file of x-app (api.env only)`);
  assert.doesNotMatch(block('worker'), /migrate\.env/);
  assert.deepEqual([...block('worker').matchAll(/path: (\S+)/g)].map((m) => m[1]), ['./api.env', './worker.env'], 'the worker adds its own file only');
});
