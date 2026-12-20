// Security review #2062 (CICD-12@cloud FR 12): guards of the deploy job and the delivery policy that the PR's own
// tests leave unpinned. Runs the command step with a stub curl (no network) and reads the owner root's access.tf.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const delivery = () => read('.github/workflows/delivery.yml');

/** The `run: |` body of the named step (10-space indent removed). */
function stepRun(text, name) {
  const at = text.indexOf(`      - name: ${name}`);
  assert.ok(at >= 0, `step «${name}»`);
  const rest = text.slice(at).split('\n').slice(1);
  const out = [];
  let inRun = false;
  for (const line of rest) {
    if (/^ {6}- /.test(line) || /^ {2}\S/.test(line)) break;
    if (/^ {8}run: \|$/.test(line)) { inRun = true; continue; }
    if (inRun) out.push(line.replace(/^ {10}/, ''));
  }
  return out.join('\n');
}

function runCommand({ tag = 'abcdef1', id = 'ocid1.instanceagentcommand.oc1.xx-test-1.cmd1', text = '== ready', state = 'SUCCEEDED', exitCode = 0 } = {}) {
  const script = stepRun(delivery(), 'Run the delivery command on the server and wait for its result');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec2062-'));
  const bin = path.join(dir, 'bin');
  const work = path.join(dir, 'deploy-session');
  fs.mkdirSync(bin);
  fs.mkdirSync(work, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(work, 'id.txt'), id);
  fs.writeFileSync(path.join(work, 'text.txt'), text);
  fs.writeFileSync(path.join(work, 'state.txt'), state);
  fs.writeFileSync(path.join(work, 'exit.json'), JSON.stringify(exitCode));
  fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash
cat >/dev/null; out=""; url=""; a=("$@")
for ((i=0;i<\${#a[@]};i++)); do case "\${a[i]}" in -o) out="\${a[i+1]}";; https://*) url="\${a[i]}";; esac; done
echo "$url" >>"$CALLS"
case "$url" in
  */instanceAgentCommands) jq -n --rawfile i "$WORK/id.txt" '{id: $i}' >"$out";;
  */status*) jq -n --rawfile t "$WORK/text.txt" --rawfile s "$WORK/state.txt" --slurpfile e "$WORK/exit.json" '{lifecycleState: $s, content: {exitCode: $e[0], text: $t}}' >"$out";;
esac
printf 200
`, { mode: 0o755 });
  assert.equal(spawnSync('openssl', ['genrsa', '-out', path.join(work, 'session.pem'), '2048']).status, 0);
  fs.writeFileSync(path.join(work, 'session.token'), 'synthetic-session');
  const env = {
    PATH: `${bin}:${process.env.PATH}`, CALLS: path.join(dir, 'calls'), WORK: work, RUNNER_TEMP: dir,
    GITHUB_STEP_SUMMARY: path.join(dir, 'summary'), GITHUB_OUTPUT: path.join(dir, 'output'), ACTION: 'release', TAG: tag, DIGEST: `sha256:${'a'.repeat(64)}`, OCI_REGION: 'xx-test-1',
    OCI_DEPLOY_COMPARTMENT_ID: 'ocid1.compartment.oc1..synthetic', OCI_DEPLOY_INSTANCE_ID: 'ocid1.instance.oc1.xx-test-1.synthetic',
  };
  const r = spawnSync('bash', ['-c', script], { env, encoding: 'utf8' });
  const calls = fs.existsSync(env.CALLS) ? fs.readFileSync(env.CALLS, 'utf8').trim().split('\n').filter(Boolean) : [];
  fs.rmSync(dir, { recursive: true });
  return { status: r.status, stdout: r.stdout, calls };
}

test('security review #2062: the command step itself refuses a malformed tag before any request (defence in depth)', () => {
  const r = runCommand({ tag: 'abcdef1; id' });
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.calls, []);
});

test('security review #2062: a malformed Run Command id from the API is refused before it reaches a request path', () => {
  const r = runCommand({ id: 'ocid1.instanceagentcommand.oc1.xx-test-1.cmd1/../../x' });
  assert.notEqual(r.status, 0);
  assert.equal(r.calls.length, 1, 'only the create call');
});

test('security review #2062: the stop-commands token is fresh for every run, and server output loses control characters', () => {
  const a = runCommand({ text: 'line\r::error::x\u001b[2Kend' });
  const b = runCommand();
  const tok = (s) => /::stop-commands::([0-9a-f]{32})\n/.exec(s)?.[1];
  assert.ok(tok(a.stdout) && tok(b.stdout));
  assert.notEqual(tok(a.stdout), tok(b.stdout), 'a fixed token lets the server output end the fence');
  assert.doesNotMatch(a.stdout, /[\r\u001b]/);
});

test('security review #2062: the approval job re-checks the digest it hands to deploy', () => {
  const run = stepRun(delivery(), 'Hand the approved digest to the delivery job');
  const check = run.indexOf('[[ "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || {');
  assert.ok(check >= 0 && check < run.indexOf('>>"$GITHUB_OUTPUT"'));
});

test('security review #2062: the access step writes the session key and token under umask 077', () => {
  const run = stepRun(delivery(), 'Get a delivery session (token exchange, no stored cloud key)');
  const u = run.indexOf('umask 077');
  assert.ok(u >= 0 && u < run.indexOf('openssl genrsa'));
});

test('security review #2062: the delivery policy refuses the group of infra.yml (willowsum-ci) as delivery_group', () => {
  const tf = read('infra/start-owner/access.tf');
  const body = /resource "oci_identity_policy" "delivery" \{([\s\S]*?)\n\}/.exec(tf)?.[1] ?? '';
  const m = /condition\s+= !can\(regex\("([^"]+)", var\.delivery_group\)\)/.exec(body);
  assert.ok(m, 'a precondition on willowsum-ci');
  const re = new RegExp(m[1].replace(/\\\\/g, '\\'));
  for (const g of ["'Default'/'willowsum-ci'", 'willowsum-ci']) assert.ok(re.test(g), g);
  assert.ok(!re.test("'Default'/'willowsum-deploy'"));
});

test('security review #2062: a re-run of deploy alone (approve not re-run) still requires the owner to have started the attempt', () => {
  const run = stepRun(delivery(), 'Check the approved release and the delivery target');
  const script = run.split('\n').filter((l) => /GITHUB_TRIGGERING_ACTOR/.test(l)).join('\n');
  assert.ok(script, 'the triggering actor is checked in the deploy job');
  const go = (actor, event = 'workflow_dispatch') =>
    spawnSync('bash', ['-c', script], { env: { GITHUB_EVENT_NAME: event, GITHUB_TRIGGERING_ACTOR: actor, GITHUB_REPOSITORY_OWNER: 'owner-login' } }).status;
  assert.equal(go('owner-login'), 0);
  assert.notEqual(go('someone-else'), 0);
  assert.notEqual(go('owner-login', 'push'), 0);
  assert.notEqual(go(''), 0);
});

test('security review #2062 (item 5): a state or exit code outside the expected values is printed as a fixed word, never as given', () => {
  const r = runCommand({ state: 'FAILED\n::warning::injected', exitCode: '1\n::notice::injected' });
  assert.notEqual(r.status, 0, 'an unknown state fails the delivery');
  const outside = r.stdout.replace(/::stop-commands::([0-9a-f]{32})\n[\s\S]*?\n::\1::\n/, '');
  assert.doesNotMatch(outside, /injected/);
  assert.match(outside, /status: unexpected/);
  assert.match(outside, /state unexpected, exit code unexpected/);
  const ok = runCommand({ state: 'SUCCEEDED', exitCode: 0 });
  assert.equal(ok.status, 0, 'the expected values still pass');
  assert.match(ok.stdout, /status: SUCCEEDED/);
});
