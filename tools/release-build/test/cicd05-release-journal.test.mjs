// CICD-05@cloud FR 5, FR 6; CICD-08@cloud FR 3, FR 4 (wave-9 row C5e, part 2): the manual rollback action of the
// delivery workflow and the release journal record it writes (owner decision 2026-12-20 «Розгортання в GitHub»: a
// GitHub deployment record, environment production). Synthetic values only; nothing reaches GitHub or the cloud.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { changesOf, JOURNAL_PLACE, journalEntry, parseServerLine, writeJournal } from '../journal.mjs';
import { approvalRecord, checkRollbackTarget } from '../lib.mjs';

const root = new URL('../../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const code = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const wf = () => code(read('.github/workflows/delivery.yml'));
const jobOf = (c, key) => new RegExp(`^ {2}${key}:\\n((?: {4}.*\\n|\\s*\\n)*)`, 'm').exec(c)?.[1] ?? '';
const SHA = 'abcdef0123456789abcdef0123456789abcdef01';
const PREV = '1234567890abcdef1234567890abcdef12345678';
const DIGEST = `sha256:${'0a'.repeat(32)}`;
const RUN = 'https://github.com/example-owner/example-repo/actions/runs/123/attempts/1';
const OWNER = 'example-owner';
const LINE = `2026-12-20T09:00:00Z action=release tag=abcdef0 digest=${DIGEST} previous=1234567 restore=willowsum-abcdef0-20261220T085900Z smoke=ok seconds=84 result=ok`;
const BACK = `2026-12-20T09:30:00Z action=rollback tag=1234567 digest=sha256:${'0b'.repeat(32)} previous=abcdef0 restore=- smoke=ok seconds=71 result=ok`;

/** The `run: |` body of the named step of delivery.yml (10-space indent removed). */
function stepRun(name) {
  const text = read('.github/workflows/delivery.yml');
  const at = text.indexOf(`      - name: ${name}`);
  assert.ok(at >= 0, `step «${name}»`);
  const out = [];
  let inRun = false;
  for (const line of text.slice(at).split('\n').slice(1)) {
    if (/^ {6}- /.test(line) || /^ {2}\S/.test(line)) break;
    if (/^ {8}run: \|$/.test(line)) { inRun = true; continue; }
    if (inRun) out.push(line.replace(/^ {10}/, ''));
  }
  return out.join('\n');
}

// ---- CICD-05 FR 5, CICD-08 FR 3: the rollback is one more fixed action of the same delivery -------------------

test('CICD-08@cloud FR 3: the delivery workflow offers exactly two fixed actions — release and rollback — chosen by the owner at the run, never free text', () => {
  const c = wf();
  const action = /^ {6}action:\n((?: {8}.*\n)+)/m.exec(c)?.[1] ?? '';
  assert.match(action, /type: choice/);
  assert.match(action, /default: release/);
  assert.deepEqual(/options:\n((?: {10}- .*\n)+)/.exec(action)?.[1].trim().split('\n').map((l) => l.trim()), ['- release', '- rollback']);
  assert.match(c, /^ {8}required: false\n {8}type: string\n/m, 'the digest is optional: a rollback takes none');
});

test('CICD-05@cloud FR 5: a rollback names its target by the 7 characters of a commit on main; the digest is never taken from the run', () => {
  const ok = { typed: '1234567', resolved: PREV, onMain: true, digest: '' };
  assert.deepEqual(checkRollbackTarget(ok), { ok: true });
  for (const patch of [{ typed: '123456' }, { typed: '1234567; id' }, { typed: 'ABCDEF0' }, { resolved: SHA }, { resolved: '' }, { onMain: false }, { digest: DIGEST }, { digest: 'x' }])
    assert.equal(checkRollbackTarget({ ...ok, ...patch }).ok, false, JSON.stringify(patch));
});

test('CICD-05@cloud FR 5, CICD-08@cloud FR 4: the approval record of a rollback names the action, the target commit and who started it, with no digest', () => {
  const at = new Date('2026-12-20T09:20:00Z');
  const { record, markdown } = approvalRecord({ owner: OWNER, sha: PREV, digest: null, runUrl: RUN, at, action: 'rollback' });
  assert.deepEqual(record, { action: 'rollback', approvedBy: OWNER, how: 'workflow_dispatch', at: '2026-12-20T09:20:00.000Z', commit: PREV, tag: '1234567', digest: null, run: RUN });
  assert.match(markdown, /^## Схвалення відкату/);
  assert.match(markdown, /Образ: з запису сервера/);
  assert.throws(() => approvalRecord({ owner: OWNER, sha: PREV, digest: DIGEST, runUrl: RUN, at, action: 'rollback' }), /no digest/);
  assert.throws(() => approvalRecord({ owner: OWNER, sha: PREV, digest: null, runUrl: RUN, at, action: 'restart' }), /action/);
  assert.equal(approvalRecord({ owner: OWNER, sha: SHA, digest: DIGEST, runUrl: RUN, at }).record.action, 'release');
});

test('CICD-05@cloud FR 5: the approve command accepts a rollback to a commit on main and refuses a digest or a target that is not on main', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rollback-approve-'));
  const out = path.join(dir, 'record.json');
  const outputs = path.join(dir, 'outputs');
  const cli = fileURLToPath(new URL('tools/release-build/index.mjs', root));
  // A throwaway repository whose origin/main has two commits, plus one commit that is not on main.
  const cwd = path.join(dir, 'repo');
  fs.mkdirSync(cwd);
  const git = (...a) => spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: '', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).stdout.trim();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  const target = git('rev-parse', 'HEAD');
  git('commit', '-q', '--allow-empty', '-m', 'two');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', '-b', 'side');
  git('commit', '-q', '--allow-empty', '-m', 'off main');
  const offMain = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-');
  const env = { PATH: process.env.PATH, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: OWNER, GITHUB_TRIGGERING_ACTOR: OWNER, GITHUB_REPOSITORY_OWNER: OWNER, ACTION: 'rollback', CONFIRM: target.slice(0, 7), DIGEST: '', GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'example-owner/example-repo', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', GITHUB_OUTPUT: outputs };
  const good = spawnSync(process.execPath, [cli, 'approve', out], { cwd, env, encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr);
  const record = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(record.action, 'rollback');
  assert.equal(record.commit, target);
  const o = fs.readFileSync(outputs, 'utf8');
  for (const line of ['action=rollback', `tag=${target.slice(0, 7)}`, `commit=${target}`, `approved_by=${OWNER}`]) assert.ok(o.split('\n').includes(line), line);
  fs.rmSync(out);
  for (const bad of [{ DIGEST }, { CONFIRM: '0000000' }, { CONFIRM: offMain.slice(0, 7) }, { ACTION: 'restart' }]) {
    const r = spawnSync(process.execPath, [cli, 'approve', out], { cwd, env: { ...env, ...bad }, encoding: 'utf8' });
    assert.equal(r.status, 1, JSON.stringify(bad));
    assert.equal(fs.existsSync(out), false, JSON.stringify(bad));
  }
  fs.rmSync(dir, { recursive: true });
});

test('CICD-05@cloud FR 5, CICD-08@cloud FR 3: the deploy job sends `deploy rollback <tag>` with no digest for a rollback, and the action comes from the approval job, never from the run input', () => {
  const c = wf();
  const deploy = jobOf(c, 'deploy');
  assert.match(deploy, /^ {6}ACTION: \$\{\{ needs\.approve\.outputs\.action \}\}$/m);
  assert.match(jobOf(c, 'approve'), /^ {6}action: \$\{\{ steps\.approval\.outputs\.action \}\}$/m);
  const check = stepRun('Check the approved release and the delivery target').split('\n').filter((l) => !/GITHUB_TRIGGERING_ACTOR|OCI_/.test(l)).join('\n');
  const go = (env) => spawnSync('bash', ['-c', check], { env: { PATH: process.env.PATH, ...env } }).status;
  assert.equal(go({ ACTION: 'release', TAG: 'abcdef0', DIGEST }), 0);
  assert.equal(go({ ACTION: 'rollback', TAG: '1234567', DIGEST: '' }), 0);
  assert.notEqual(go({ ACTION: 'rollback', TAG: '1234567', DIGEST }), 0, 'a rollback with a digest');
  assert.notEqual(go({ ACTION: 'release', TAG: 'abcdef0', DIGEST: '' }), 0, 'a release without a digest');
  assert.notEqual(go({ ACTION: 'restart', TAG: 'abcdef0', DIGEST }), 0, 'an action outside the list');
  assert.notEqual(go({ TAG: 'abcdef0', DIGEST }), 0, 'no action');
});

// ---- CICD-05 FR 6, CICD-08 FR 4: the release journal record -----------------------------------------------------

test('CICD-05@cloud FR 6: the server journal line is read only in its fixed form; anything else is no line at all', () => {
  assert.deepEqual(parseServerLine(LINE), { at: '2026-12-20T09:00:00Z', action: 'release', tag: 'abcdef0', digest: DIGEST, previous: '1234567', restore: 'willowsum-abcdef0-20261220T085900Z', smoke: 'ok', seconds: 84, result: 'ok' });
  assert.equal(parseServerLine(BACK).previous, 'abcdef0');
  assert.equal(parseServerLine(LINE.replace('result=ok', 'result=failed: smoke, back to 1234567')).result, 'failed: smoke, back to 1234567');
  assert.equal(parseServerLine(LINE.replace('previous=1234567', 'previous=-')).previous, null);
  for (const bad of ['', LINE.replace('smoke=ok', 'smoke=maybe'), LINE.replace('result=ok', 'result=ok `x`'), `${LINE}\nmore`, LINE.replace('tag=abcdef0', 'tag=abc'), LINE.replace('action=release', 'action=restart'), LINE.replace('result=ok', `result=${'x'.repeat(201)}`)])
    assert.equal(parseServerLine(bad), null, JSON.stringify(bad.slice(-40)));
});

test('CICD-05@cloud FR 6: the PRs and requirement IDs between the previous live release and this one come from the commit subjects of main', () => {
  const log = ['CICD-05: smoke after the switch (#2078)', 'BUD-03, BUD-16: budget widget (#1990)', 'docs: wave plan (#2001)', 'UTF-8 fix without a PR', 'CICD-05: second part (#2080)'].join('\n');
  const known = (id) => ['CICD-05', 'BUD-03', 'BUD-16'].includes(id);
  assert.deepEqual(changesOf(log, known), { prs: [1990, 2001, 2078, 2080], requirements: ['BUD-03', 'BUD-16', 'CICD-05'], commits: 5, truncated: false });
  const many = Array.from({ length: 150 }, (_, i) => `X: change (#${i + 1})`).join('\n');
  const capped = changesOf(many, () => false);
  assert.equal(capped.prs.length, 100);
  assert.equal(capped.truncated, true);
  assert.deepEqual(changesOf('', known), { prs: [], requirements: [], commits: 0, truncated: false });
});

const approval = { action: 'release', approvedBy: OWNER, at: '2026-12-20T08:58:00.000Z', commit: SHA, tag: 'abcdef0', digest: DIGEST, run: RUN };

test('CICD-05@cloud FR 6, CICD-08@cloud FR 4: the journal entry holds version, time, who approved, the PRs and IDs, the smoke result and the outcome', () => {
  const changes = { prs: [2078], requirements: ['CICD-05'], commits: 1, truncated: false };
  const e = journalEntry({ approval, server: parseServerLine(LINE), job: 'success', changes });
  assert.equal(e.state, 'success');
  assert.deepEqual(e.record, {
    journal: 'willowsum-release/1', action: 'release', version: { tag: 'abcdef0', commit: SHA, digest: DIGEST }, approvedBy: OWNER, approvedAt: approval.at, requestedBy: OWNER,
    run: RUN, at: '2026-12-20T09:00:00Z', previous: '1234567', restorePoint: 'willowsum-abcdef0-20261220T085900Z', smoke: 'ok', seconds: 84, result: 'ok',
    changes: { from: '1234567', direction: 'added', prs: [2078], requirements: ['CICD-05'], commits: 1, truncated: false },
  });
  assert.match(e.description, /^release abcdef0: smoke ok, ok$/);
  assert.ok(e.description.length <= 140);
  for (const v of ['abcdef0', DIGEST, OWNER, '#2078', 'CICD-05', 'smoke: ok', '84 с', RUN]) assert.ok(e.markdown.includes(v), v);
  assert.doesNotMatch(e.markdown, /Схвалюю|Approved/);
});

test('CICD-05@cloud FR 6: a failed smoke, a failed job or a missing server line is a failure record, never a success', () => {
  const failed = journalEntry({ approval, server: parseServerLine(LINE.replace('smoke=ok', 'smoke=failed').replace('result=ok', 'result=failed: smoke, back to 1234567')), job: 'failure', changes: null });
  assert.equal(failed.state, 'failure');
  assert.equal(failed.record.smoke, 'failed');
  assert.equal(journalEntry({ approval, server: parseServerLine(LINE), job: 'failure', changes: null }).state, 'failure', 'the job failed after the server line');
  const none = journalEntry({ approval, server: null, job: 'failure', changes: null });
  assert.equal(none.state, 'error');
  assert.equal(none.record.result, 'no server journal line (the delivery stopped before the server or its output was unreadable)');
  assert.equal(none.record.changes, null);
  assert.equal(journalEntry({ approval, server: parseServerLine(LINE.replace('tag=abcdef0', 'tag=fffffff')), job: 'success', changes: null }).state, 'error', 'a line of another release');
});

test('CICD-05@cloud FR 5, FR 6: a rollback record carries the time of the rollback and lists the PRs it took out', () => {
  const a = { ...approval, action: 'rollback', commit: PREV, tag: '1234567', digest: null };
  const e = journalEntry({ approval: a, server: parseServerLine(BACK), job: 'success', changes: { prs: [2078], requirements: ['CICD-05'], commits: 1, truncated: false } });
  assert.equal(e.state, 'success');
  assert.equal(e.record.seconds, 71);
  assert.equal(e.record.version.digest, `sha256:${'0b'.repeat(32)}`, 'the digest the server went back to');
  assert.equal(e.record.changes.direction, 'removed');
  assert.match(e.markdown, /Час відкату: 71 с/);
});

test('CICD-05@cloud FR 6 (owner decision 2026-12-20 «Розгортання в GitHub»): the journal is a GitHub deployment record in production, behind one writer whose place can be switched; the ref is main (lead decision 2026-12-20)', () => {
  assert.equal(JOURNAL_PLACE, 'github-deployment');
  const calls = [];
  const api = (method, route, body) => {
    calls.push({ method, route, body });
    return route.endsWith('/deployments') ? { id: 42 } : {};
  };
  const e = journalEntry({ approval, server: parseServerLine(LINE), job: 'success', changes: null });
  writeJournal(e, { repo: 'example-owner/example-repo', api });
  assert.equal(calls.length, 2);
  const [create, status] = calls;
  assert.deepEqual([create.method, create.route], ['POST', 'repos/example-owner/example-repo/deployments']);
  assert.deepEqual(
    { ...create.body, payload: undefined },
    { ref: 'main', task: 'deploy', environment: 'production', auto_merge: false, required_contexts: [], production_environment: true, transient_environment: false, description: e.description, payload: undefined },
  );
  assert.deepEqual(create.body.payload, e.record);
  assert.equal(create.body.payload.version.commit, SHA, 'the released commit is in the payload, not in the ref');
  assert.deepEqual([status.method, status.route], ['POST', 'repos/example-owner/example-repo/deployments/42/statuses']);
  assert.deepEqual(status.body, { state: 'success', environment: 'production', log_url: RUN, description: e.description });
  const back = journalEntry({ approval: { ...approval, action: 'rollback', commit: PREV, tag: '1234567', digest: null }, server: parseServerLine(BACK), job: 'success', changes: null });
  calls.length = 0;
  writeJournal(back, { repo: 'example-owner/example-repo', api });
  assert.equal(calls[0].body.task, 'deploy:rollback');
  assert.equal(calls[0].body.ref, 'main', 'production allows deployments only from branch main');
  assert.equal(calls[0].body.payload.version.commit, PREV, 'the rolled-back-to commit is in the payload');
  assert.throws(() => writeJournal(e, { repo: 'example-owner/example-repo', api, place: 'file' }), /unknown journal place/);
  assert.throws(() => writeJournal(e, { repo: '../x', api }), /repository/);
  assert.throws(() => writeJournal(e, { repo: 'example-owner/example-repo', api: () => ({}) }), /deployment id/);
});

test('CICD-05@cloud FR 6: the deploy job hands on only a server journal line of the fixed form, and the journal job alone may write deployments', () => {
  const c = wf();
  const cmd = stepRun('Run the delivery command on the server and wait for its result');
  const grab = cmd.indexOf('server_line=');
  assert.ok(grab > 0 && grab < cmd.indexOf('[ "$state" = SUCCEEDED ] && [ "$exit_code" = 0 ]'), 'written before the result check, so a failed delivery is journalled too');
  assert.match(jobOf(c, 'deploy'), /^ {6}server_line: \$\{\{ steps\.command\.outputs\.server_line \}\}$/m);
  const journal = jobOf(c, 'journal');
  assert.ok(journal, 'the journal job exists');
  assert.match(journal, /^ {4}needs: \[approve, deploy\]$/m);
  assert.match(journal, /^ {4}if: \$\{\{ always\(\) && github\.repository == 'minakovval\/Willowsum' && github\.ref == 'refs\/heads\/main' && needs\.approve\.result == 'success' && needs\.deploy\.result != 'skipped' \}\}$/m);
  const perms = (/^ {4}permissions:\n((?: {6}.*\n)*)/m.exec(journal)?.[1] ?? '').replace(/\s*#.*$/gm, '').trim().split('\n').map((l) => l.trim());
  assert.deepEqual(perms, ['contents: read', 'deployments: write']);
  assert.doesNotMatch(journal, /environment:|id-token|secrets\.|inputs\.|oraclecloud|\/opt\/willowsum/);
  assert.match(journal, /run: node tools\/release-build\/index\.mjs journal\n/);
  for (const [k, job] of [['approve', jobOf(c, 'approve')], ['deploy', jobOf(c, 'deploy')]]) assert.doesNotMatch(job, /deployments:/, `${k}: no deployments permission`);
  assert.equal([...c.matchAll(/deployments: write/g)].length, 1);
});

test('CICD-05@cloud FR 6: the command step keeps the last server journal line only when it has the fixed form', () => {
  const cmd = stepRun('Run the delivery command on the server and wait for its result');
  const lines = cmd.split('\n');
  const from = lines.findIndex((l) => l.startsWith('journal_re='));
  const to = lines.findIndex((l) => l.includes('server_line='));
  assert.ok(from >= 0 && to > from);
  const snippet = lines.slice(from, to + 1).join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-line-'));
  const run = (text) => {
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ content: { text } }));
    fs.writeFileSync(path.join(dir, 'out'), '');
    const r = spawnSync('bash', ['-c', `set -euo pipefail\nwork="${dir}"\n${snippet}`], { env: { PATH: process.env.PATH, GITHUB_OUTPUT: path.join(dir, 'out') }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return fs.readFileSync(path.join(dir, 'out'), 'utf8');
  };
  assert.equal(run(`== pull\n== release journal: ${BACK}\n== release journal: ${LINE}\n`), `server_line=${LINE}\n`);
  assert.equal(run(`== release journal: ${LINE.replace('result=ok', 'result=ok $(id)')}\n`), 'server_line=\n');
  assert.equal(run('== no journal\n'), 'server_line=\n');
  fs.rmSync(dir, { recursive: true });
});

// Security review round 1 (PR #2099): each layer of the rollback digest check and of the journal guards fails on its own.
test('CICD-05@cloud FR 5: the approval job hands on no digest for a rollback and only a well-formed one for a release', () => {
  const body = stepRun('Hand the approved digest to the delivery job');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approved-digest-'));
  const go = (env) => {
    const out = path.join(dir, 'out');
    fs.writeFileSync(out, '');
    const r = spawnSync('bash', ['-c', body], { env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, ...env }, encoding: 'utf8' });
    return { status: r.status, out: fs.readFileSync(out, 'utf8') };
  };
  assert.deepEqual(go({ ACTION: 'rollback', DIGEST: '' }), { status: 0, out: 'digest=\n' });
  assert.deepEqual(go({ ACTION: 'release', DIGEST }), { status: 0, out: `digest=${DIGEST}\n` });
  for (const env of [{ ACTION: 'rollback', DIGEST }, { ACTION: 'rollback', DIGEST: 'x' }, { ACTION: 'release', DIGEST: '' }]) {
    const r = go(env);
    assert.notEqual(r.status, 0, JSON.stringify(env));
    assert.equal(r.out, '', JSON.stringify(env));
  }
  fs.rmSync(dir, { recursive: true });
});

test('CICD-05@cloud FR 5, CICD-08@cloud FR 3: the command step itself builds only the two fixed forms and refuses a rollback with a digest', () => {
  const cmd = stepRun('Run the delivery command on the server and wait for its result').split('\n');
  const from = cmd.findIndex((l) => l.startsWith('case "$ACTION" in'));
  const to = cmd.findIndex((l, i) => i > from && l.startsWith('esac'));
  assert.ok(from >= 0 && to > from);
  const body = `set -euo pipefail\n${cmd.slice(from, to + 1).join('\n')}\nprintf 'ARGS=%s' "$args"`;
  const go = (env) => spawnSync('bash', ['-c', body], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  assert.equal(go({ ACTION: 'rollback', TAG: '1234567', DIGEST: '' }).stdout, 'ARGS=rollback 1234567');
  assert.equal(go({ ACTION: 'release', TAG: 'abcdef0', DIGEST }).stdout, `ARGS=abcdef0 ${DIGEST}`);
  for (const env of [{ ACTION: 'rollback', TAG: '1234567', DIGEST }, { ACTION: 'release', TAG: 'abcdef0', DIGEST: '' }, { ACTION: 'rollback', TAG: '1234567;id', DIGEST: '' }, { ACTION: 'restart', TAG: 'abcdef0', DIGEST }]) {
    const r = go(env);
    assert.notEqual(r.status, 0, JSON.stringify(env));
    assert.doesNotMatch(r.stdout, /ARGS=/, JSON.stringify(env));
  }
});

test('CICD-05@cloud FR 6: a server line of another action, or one that does not say ok, is never a success record', () => {
  const back = { ...approval, action: 'rollback', digest: null };
  assert.equal(journalEntry({ approval: back, server: parseServerLine(LINE), job: 'success', changes: null }).state, 'error', 'a release line for a rollback run');
  const notOk = parseServerLine(LINE.replace('result=ok', 'result=failed: smoke, back to 1234567'));
  assert.equal(journalEntry({ approval, server: notOk, job: 'success', changes: null }).state, 'failure', 'the server did not say ok');
});

test('CICD-05@cloud FR 6, CICD-08@cloud FR 4: the journal command writes nothing to GitHub when an approval output is malformed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-cli-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const calls = path.join(dir, 'calls');
  // A fake gh: records each call and answers with a deployment id.
  fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env bash\ncat >/dev/null\necho "$*" >>"${calls}"\necho '{"id":7}'\n`, { mode: 0o755 });
  const cli = fileURLToPath(new URL('tools/release-build/index.mjs', root));
  const env = {
    PATH: `${bin}:${process.env.PATH}`, ACTION: 'release', TAG: 'abcdef0', COMMIT: SHA, DIGEST, APPROVED_BY: OWNER, APPROVED_AT: approval.at, SERVER_LINE: LINE,
    DEPLOY_RESULT: 'success', GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'example-owner/example-repo', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1',
  };
  const go = (patch) => {
    fs.rmSync(calls, { force: true });
    const r = spawnSync(process.execPath, [cli, 'journal'], { cwd: dir, env: { ...env, ...patch }, encoding: 'utf8' });
    return { status: r.status, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [] };
  };
  // SERVER_LINE names previous=1234567, which this empty directory cannot resolve: no git log, the record has no changes.
  const ok = go({});
  assert.equal(ok.status, 0);
  assert.equal(ok.calls.length, 2, 'one deployment and its status');
  for (const patch of [
    { COMMIT: `1${SHA.slice(1)}` }, // the commit does not start with the tag
    { APPROVED_BY: 'example owner' },
    { APPROVED_BY: 'a\nb' },
    { APPROVED_AT: '2026-12-20' },
    { DIGEST: 'sha256:x' },
    { ACTION: 'restart' },
  ]) {
    const r = go(patch);
    assert.notEqual(r.status, 0, JSON.stringify(patch));
    assert.deepEqual(r.calls, [], JSON.stringify(patch));
  }
  fs.rmSync(dir, { recursive: true });
});
