// CICD-05 FR1, FR6; groundwork for CICD-08 п. 3–4 (release cloud C5c part 2): the release approval — the owner's own manual start
// of the delivery workflow, the typed 7 characters, the digest, and the record of who approved. Synthetic values only;
// nothing is run against GitHub or the cloud.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { approvalRecord, checkConfirm, checkDigest, checkInitiator } from '../lib.mjs';

const root = new URL('../../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const code = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const wf = read('.github/workflows/delivery.yml');
const SHA = 'abcdef0123456789abcdef0123456789abcdef01';
const DIGEST = `sha256:${'0a'.repeat(32)}`;
const RUN = 'https://github.com/example-owner/example-repo/actions/runs/123/attempts/1';
const OWNER = 'example-owner';

test('CICD-05@cloud FR1: only a manual run started by the repository owner passes — another login, a re-run by someone else or another event fails', () => {
  const ok = { event: 'workflow_dispatch', actor: OWNER, triggeringActor: OWNER, owner: OWNER };
  assert.deepEqual(checkInitiator(ok), { ok: true });
  for (const patch of [{ event: 'push' }, { event: 'schedule' }, { event: undefined }, { actor: 'someone-else' }, { triggeringActor: 'someone-else' }, { actor: undefined }, { owner: '' }, { owner: 'a b' }])
    assert.equal(checkInitiator({ ...ok, ...patch }).ok, false, JSON.stringify(patch));
});

test('CICD-05@cloud FR1: the owner confirms the release by typing the first 7 characters of the commit hash', () => {
  assert.deepEqual(checkConfirm({ typed: 'abcdef0', sha: SHA }), { ok: true });
  for (const typed of ['abcdef1', 'ABCDEF0', 'abcdef', 'abcdef01', ' abcdef0', 'abcdef0\n', '', undefined, '$(id)'])
    assert.equal(checkConfirm({ typed, sha: SHA }).ok, false, JSON.stringify(typed));
});

test('CICD-05@cloud FR1: the image is named by one sha256 digest and nothing else (it reaches the server command only after this check)', () => {
  assert.deepEqual(checkDigest(DIGEST), { ok: true });
  for (const d of [`sha256:${'0A'.repeat(32)}`, `sha256:${'0a'.repeat(31)}`, `sha512:${'0a'.repeat(32)}`, `${DIGEST} x`, `${DIGEST};id`, 'latest', '', null])
    assert.equal(checkDigest(d).ok, false, String(d));
});

test('CICD-05@cloud FR6 (approval part; CICD-08@cloud п. 4 stays open until the Run Command job): the approval record names who approved (the account that started the run), when, the commit, tag, digest and the run', () => {
  const at = new Date('2026-12-19T20:00:00Z');
  const { record, markdown } = approvalRecord({ owner: OWNER, sha: SHA, digest: DIGEST, runUrl: RUN, at });
  assert.deepEqual(record, { action: 'release', approvedBy: OWNER, how: 'workflow_dispatch', at: '2026-12-19T20:00:00.000Z', commit: SHA, tag: 'abcdef0', digest: DIGEST, run: RUN });
  assert.match(markdown, /Хто схвалив: запуск `workflow_dispatch` від облікового запису `example-owner` \(ініціатор/);
  for (const v of [SHA, 'abcdef0', DIGEST, RUN, '2026-12-19T20:00:00.000Z']) assert.ok(markdown.includes(v), v);
  assert.doesNotMatch(markdown, /Схвалюю|Approved/, 'the record never claims an approval in the words only the owner writes');
  for (const patch of [{ digest: 'sha256:x' }, { runUrl: 'https://example.test/run' }, { at: new Date('x') }, { sha: 'abc' }])
    assert.throws(() => approvalRecord({ owner: OWNER, sha: SHA, digest: DIGEST, runUrl: RUN, at, ...patch }), JSON.stringify(patch));
});

test('CICD-05@cloud FR1: the approve command refuses a run started by someone else and writes no record', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approve-'));
  const out = path.join(dir, 'record.json');
  const cli = fileURLToPath(new URL('tools/release-build/index.mjs', root));
  const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: fileURLToPath(root), encoding: 'utf8' }).stdout.trim();
  const env = { PATH: process.env.PATH, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: OWNER, GITHUB_TRIGGERING_ACTOR: OWNER, GITHUB_REPOSITORY_OWNER: OWNER, CONFIRM: sha.slice(0, 7), DIGEST, GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'example-owner/example-repo', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1' };
  const good = spawnSync(process.execPath, [cli, 'approve', out], { cwd: fileURLToPath(root), env, encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).approvedBy, OWNER);
  fs.rmSync(out);
  const bad = spawnSync(process.execPath, [cli, 'approve', out], { cwd: fileURLToPath(root), env: { ...env, GITHUB_TRIGGERING_ACTOR: 'someone-else' }, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /not by the owner/);
  assert.equal(fs.existsSync(out), false);
  fs.rmSync(dir, { recursive: true });
});

test('CICD-05@cloud FR1 / CICD-12: the delivery workflow runs only by hand on main, takes the inputs through env, the approval job holds no secret, no OIDC token and no environment', () => {
  const c = code(wf);
  const approveJob = /^ {2}approve:\n((?: {4}.*\n|\s*\n)*)/m.exec(c)?.[1] ?? '';
  assert.ok(approveJob, 'the approval job exists');
  assert.match(c, /^on:\n {2}workflow_dispatch:\n/m);
  assert.doesNotMatch(c, /^ {2}(push|pull_request|pull_request_target|schedule|workflow_call|workflow_run|repository_dispatch):/m, 'manual only');
  assert.match(c, /^permissions: \{\}$/m);
  assert.match(c, /if: \$\{\{ github\.repository == 'minakovval\/Willowsum' && github\.ref == 'refs\/heads\/main' \}\}/);
  assert.doesNotMatch(approveJob, /secrets\.|id-token|environment:|: write\b/, 'the approval job has no credential');
  for (const line of c.split('\n').filter((l) => /inputs\./.test(l))) assert.match(line, /^\s+(ACTION|CONFIRM|DIGEST): \$\{\{ inputs\.(action|confirm|digest) \}\}$/, `inputs only through env: ${line.trim()}`);
  assert.match(c, /run: node tools\/release-build\/index\.mjs verify\n/, 'the commit is on main and its CI was green');
  assert.match(c, /run: node tools\/release-build\/index\.mjs approve "\$RUNNER_TEMP\/release-approval\.json"/);
  assert.match(c, /name: release-approval-\$\{\{ steps\.approval\.outputs\.action \}\}-\$\{\{ steps\.approval\.outputs\.tag \}\}[^]*retention-days: 90/);
  for (const m of c.matchAll(/uses:\s*(\S+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, m[1]);
});

test('CICD-05@cloud FR1: the server is reached only after the approval — the approval job has no cloud call, the deploy job needs it and takes its tag and digest', () => {
  const c = code(wf);
  const approveJob = /^ {2}approve:\n((?: {4}.*\n|\s*\n)*)/m.exec(c)?.[1] ?? '';
  assert.doesNotMatch(approveJob, /instanceAgentCommands|oraclecloud\.com|\/opt\/willowsum\/deploy|curl|ssh /);
  assert.match(c, /^ {2}deploy:\n {4}needs: approve\n/m);
  assert.match(approveJob, /digest: \$\{\{ steps\.approved\.outputs\.digest \}\}/);
  assert.doesNotMatch(c, /ssh |scp /, 'no SSH from CI (ADR-0016)');
});