// Release cloud C5e part 3 (CICD-05@cloud FR 4): the 5xx watch of the first 10 minutes after a release (owner decision
// 2026-12-20: «5 % і не менше 5 помилок»), the safe stop when the old slot is never ready after a failed smoke test,
// and the journal alphabet of the delivery script. The scripts run against fakes (docker, deploy, sleep, date, the
// systemd tools); synthetic values only, nothing reaches a cloud, Docker or a database. No file under docs/ is read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';
import { OLD, at, deploy, release } from '../lib/release-harness.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const watchSource = read('infra/server/watch');
const code = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
// Verbatim lines of caddy:2.10.2 (the pinned image) behind the Caddyfile of infra/server, a 502 from an unreachable slot
// included: a Caddyfile site is counted as one `subroute`; there is no `reverse_proxy` series (review of #2112).
const CADDY_2_10_2 = [
  '# HELP caddy_http_request_duration_seconds Histogram of round-trip request durations.',
  'caddy_http_request_duration_seconds_count{code="200",handler="subroute",method="GET",server="srv0"} 6',
  'caddy_http_request_duration_seconds_count{code="500",handler="subroute",method="GET",server="srv0"} 5',
  'caddy_http_request_duration_seconds_count{code="502",handler="subroute",method="GET",server="srv0"} 1',
];

// As the real proxy: its admin listens on 127.0.0.1 only (inside the container `localhost` is ::1, refused).
const ONLY_IPV4_ADMIN = '[ "${@: -1}" = "http://127.0.0.1:2019/metrics" ] || { echo "wget: Connection refused" >&2; exit 1; }';

/**
 * Runs infra/server/watch. `readings` are the cumulative counters [requests, 5xx] of each reading (the last repeats);
 * a null reading is a failed one. Time is a fake clock moved by the fake `sleep`.
 */
function watch({ readings, previous = `abc1234 ${OLD}`, current = 'abcdef0 sha256:x', deployFails = false, hook = true, tag = 'abcdef0' }) {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'c5e-watch-'));
  const bin = path.join(T, 'bin');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(T, 'app'));
  fs.writeFileSync(path.join(T, 'app/previous'), `${previous}\n`);
  fs.writeFileSync(path.join(T, 'app/current'), `${current}\n`);
  if (hook) fs.writeFileSync(path.join(T, 'app/alert'), '#!/bin/sh\nprintf "HOOK %s\\n" "$1" >>"$T/log"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(T, 'clock'), '1000000');
  fs.writeFileSync(path.join(T, 'readings.json'), JSON.stringify(readings));
  fs.writeFileSync(path.join(T, 'n'), '0');
  const sh = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  sh('sleep', 'echo $(( $(cat "$T/clock") + $1 )) >"$T/clock"');
  sh('date', '[ "$1" = "+%s" ] && cat "$T/clock" || exec /usr/bin/date "$@"');
  sh(
    'docker',
    `${ONLY_IPV4_ADMIN}
n=$(cat "$T/n"); echo $((n + 1)) >"$T/n"
printf 'docker %s\\n' "$*" >>"$T/log"
node -e '
const r = JSON.parse(require("fs").readFileSync(process.env.T + "/readings.json", "utf8"));
const v = r[Math.min(Number(process.argv[1]), r.length - 1)];
if (v === null) process.exit(1);
const line = (s, n, h) => "caddy_http_request_duration_seconds_count{code=\\"" + s + "\\",handler=\\"" + h + "\\",method=\\"GET\\",server=\\"srv0\\"} " + n;
console.log("# HELP caddy_http_request_duration_seconds x");
console.log(line(200, v[0] - v[1], "subroute"));
console.log(line(503, v[1], "subroute"));
console.log(line(308, 7777, "static_response"));
console.log(line(500, 9999, "static_response"));
' "$n"`,
  );
  sh('deploy', `printf 'deploy %s\\n' "$*" >>"$T/log"\n${deployFails ? 'exit 1' : 'exit 0'}`);
  const script = watchSource
    .replace('app=/opt/willowsum/app', `app='${T}/app'`)
    .replace('deploy=/opt/willowsum/deploy', `deploy='${bin}/deploy'`);
  assert.notEqual(script, watchSource);
  const r = spawnSync('bash', ['-c', script, 'watch', tag], { env: { PATH: `${bin}:${process.env.PATH}`, T }, encoding: 'utf8' });
  const rd = (f) => (fs.existsSync(path.join(T, f)) ? fs.readFileSync(path.join(T, f), 'utf8') : '');
  const out = { status: r.status, stderr: r.stderr, log: rd('log'), journal: rd('app/releases.log'), elapsed: Number(rd('clock')) - 1000000 };
  fs.rmSync(T, { recursive: true });
  return out;
}

const steady = (total, five) => [[1000, 10], ...Array.from({ length: 25 }, () => [1000 + total, 10 + five])];
const record = (r) => r.lines.findLast((l) => l.startsWith('RECORD '));
const rolledBack = (r) => /^deploy rollback abc1234$/m.test(r.log);

test('CICD-05@cloud FR 4: 5 errors and 5 % of the requests roll the release back, with the previous tag, the cause in the journal and an alert', () => {
  const r = watch({ readings: steady(100, 5) });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(rolledBack(r), r.log);
  assert.match(r.journal, /action=watch tag=abcdef0 .* result=5xx 5 of 100 requests; rolling back to abc1234$/m);
  assert.match(r.stderr, /^ALERT: release abcdef0 was rolled back to abc1234: 5 of 100 requests answered 5xx within 10 minutes$/m);
  assert.match(r.log, /^HOOK release abcdef0 was rolled back/m, 'the alert hook of the owner is called');
});

test('CICD-05@cloud FR 4: both conditions are needed — 4 errors of 40 requests (10 %) and 5 errors of 101 requests (4.95 %) change nothing; 5 of 99 does', () => {
  for (const [total, five, back] of [[40, 4, false], [101, 5, false], [100, 5, true], [99, 5, true], [10_000, 500, true], [10_000, 499, false], [5, 5, true]]) {
    const r = watch({ readings: steady(total, five) });
    assert.equal(rolledBack(r), back, `${five} of ${total}\n${r.log}`);
    assert.equal(r.status, 0, r.stderr);
  }
});

test('CICD-05@cloud FR 4: the answers of the site count (not the redirect of port 80, other status codes are not 5xx), and counters since the start of the watch, not since the proxy started', () => {
  assert.match(watchSource, /handler="subroute"/);
  const r = watch({ readings: [[50_000, 4000], [50_100, 4002], [50_200, 4003]] }); // the fake adds 9999 5xx of static_response: ignored
  assert.equal(rolledBack(r), false, r.log);
  assert.match(r.journal, /result=ok: 5xx below the threshold for 10 minutes$/m);
});

test('CICD-05@cloud FR 4: the counters are read from what Caddy 2.10.2 really prints behind this Caddyfile — 12 answers, 6 of them 5xx', () => {
  const fn = watchSource.slice(watchSource.indexOf('read_counters() {'), watchSource.indexOf('\n}\n', watchSource.indexOf('read_counters() {')) + 3);
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'c5e-caddy-'));
  fs.writeFileSync(path.join(T, 'docker'), `#!/usr/bin/env bash\n${ONLY_IPV4_ADMIN}\ncat <<'X'\n${CADDY_2_10_2.join('\n')}\nX\n`, { mode: 0o755 });
  const r = spawnSync('bash', ['-c', `set -euo pipefail\n${fn}\nread_counters`], { env: { PATH: `${T}:${process.env.PATH}` }, encoding: 'utf8' });
  fs.rmSync(T, { recursive: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '12 6\n');
});

test('CICD-05@cloud FR 4: the watch lasts 10 minutes after the switch, reads every 30 seconds, and ends with an ok line when nothing happened', () => {
  const r = watch({ readings: steady(1000, 1) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.elapsed, 600);
  assert.equal((r.log.match(/^docker exec willowsum-caddy wget -q -O - http:\/\/127\.0\.0\.1:2019\/metrics$/gm) ?? []).length, 21, 'the base reading and 20 more');
  assert.equal(rolledBack(r), false);
  assert.match(r.journal, /action=watch .* seconds=600 result=ok: 5xx below the threshold for 10 minutes$/m);
});

test('CICD-05@cloud FR 4: a restarted proxy (counters back to zero) starts the count again instead of hiding errors or inventing them', () => {
  const r = watch({ readings: [[1000, 10], [1100, 10], [20, 6], ...Array.from({ length: 20 }, () => [100, 6])] });
  assert.ok(rolledBack(r), `6 of 100 after the reset\n${r.log}`);
});

test('CICD-05@cloud FR 4: another release taking over ends the watch quietly — no rollback of the new release', () => {
  const r = watch({ readings: steady(100, 50), current: 'fedcba9 sha256:y' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(rolledBack(r), false);
  assert.equal(r.journal, '');
});

test('CICD-05@cloud FR 4: a failed automatic rollback is loud — exit 1, a journal line, an alert; and so is a watch that cannot read the counters', () => {
  const failed = watch({ readings: steady(100, 50), deployFails: true });
  assert.equal(failed.status, 1);
  assert.match(failed.journal, /result=failed: automatic rollback$/m);
  assert.match(failed.stderr, /^ALERT: release abcdef0 answers 5xx \(50 of 100 requests\) and the automatic rollback failed or has no target: roll back by hand$/m);
  const noTarget = watch({ readings: steady(100, 50), previous: '' });
  assert.equal(noTarget.status, 1);
  assert.equal(rolledBack(noTarget), false);
  const blind = watch({ readings: [null] });
  assert.equal(blind.status, 1);
  assert.match(blind.journal, /result=failed: no counters$/m);
  assert.match(blind.stderr, /^ALERT: 5xx watch of release abcdef0 could not read the counters/m);
  const noHook = watch({ readings: steady(100, 50), deployFails: true, hook: false });
  assert.equal(noHook.status, 1, 'a missing alert hook changes nothing but the hook call');
  assert.doesNotMatch(noHook.log, /HOOK/);
});

test('CICD-05@cloud FR 4: the watch takes one argument, a 7-character tag, and its journal lines keep the fixed alphabet of the release journal', () => {
  for (const args of [[], ['ABC1234'], ['abc123'], ['abcdef0', 'x'], ['$(id)']]) {
    const r = spawnSync('bash', [path.join(REPO_ROOT, 'infra/server/watch'), ...args], { encoding: 'utf8' });
    assert.equal(r.status, 1, JSON.stringify(args));
    assert.match(r.stderr, /usage: watch <tag>/);
  }
  const results = [...code(watchSource).matchAll(/journal "([^"]*)"/g)].map((m) => m[1].replace(/\$\{?[A-Za-z_]+\}?/g, 'x'));
  assert.ok(results.length >= 4);
  for (const result of results) assert.match(result, /^[A-Za-z0-9 ,;:()._/-]+$/, result);
});

test('CICD-05@cloud FR 4: the proxy counts answers per status code without a log, the watch is installed by setup.sh and started as its own unit by a release that passed its smoke test', () => {
  assert.match(code(read('infra/server/Caddyfile')), /^\{\n\tmetrics\n\tservers \{\n\t\tprotocols h1 h2\n(?:\t\ttimeouts \{\n(?:\t\t\t[^\n]*\n)+\t\t\}\n)?\t\}/);
  assert.doesNotMatch(code(read('infra/server/Caddyfile')), /^\s*log\b/m, 'no access log of the proxy (no address of a person)');
  const setup = read('infra/server/setup.sh');
  assert.match(setup, /compose\.app\.yaml deploy watch imds-guard; do/);
  assert.match(setup, /for f in deploy watch imds-guard; do/);
  const ok = release();
  assert.equal(ok.status, 0, ok.log);
  const start = at(ok.lines, /^systemd-run --quiet --collect --unit=willowsum-watch \/opt\/willowsum\/watch abcdef0$/);
  assert.ok(start > at(ok.lines, /smoke\.ts/) && start > at(ok.lines, /stop api-a$/) && start < at(ok.lines, /^RECORD ok /), ok.log);
  for (const [name, r] of [
    ['a failed smoke test', release({ env: { FAIL_SMOKE: '1' } })],
    ['a rollback', release({ action: 'rollback', tag: 'abc1234', digest: '', previous: `abcdef0 sha256:${'0b'.repeat(32)}`, slot: 'b', files: { previous: `abc1234 ${OLD}\n` } })],
  ]) assert.equal(at(r.lines, /^systemd-run/), -1, `no watch after ${name}`);
  const noUnit = release({ env: { FAIL_WATCH: '1' } });
  assert.equal(noUnit.status, 0, 'the release itself stands');
  assert.ok(at(noUnit.lines, /^ALERT release abcdef0 is live but the 5xx watch could not be started/) >= 0, noUnit.log);
  assert.match(code(deploy), /^\[ "\$action" = rollback \] \|\| check_db_passwords\n\[ "\$action" = rollback \] \|\| systemctl stop willowsum-watch/m, 'the watch of the release before ends when a release starts');
});

test('CICD-05@cloud FR 4: when the old slot is never ready after a failed smoke test, the failed image does not keep serving — 503, the new slot, the worker and the scheduler stop, a journal line and an alert', () => {
  const r = release({ env: { FAIL_SMOKE: '1', HEALTH_a: 'unhealthy' } });
  assert.equal(r.status, 1, r.log);
  assert.equal(r.live, '', 'the route no longer names the failed slot');
  assert.match(r.route, /respond "Not deployed" 503/);
  assert.ok(at(r.lines, /stop worker scheduler$/) > at(r.lines, /smoke\.ts/), r.log);
  assert.ok(at(r.lines, /stop api-b$/) > at(r.lines, /smoke\.ts/), r.log);
  assert.equal(at(r.lines, /stop api-a$/), -1);
  assert.equal(r.current, '', 'the failed release is not recorded as live');
  assert.match(record(r), /^RECORD failed: smoke, previous release not ready; not served \(503\)/);
  assert.ok(at(r.lines, /^ALERT release abcdef0 failed: smoke and previous release not ready: the proxy answers 503/) >= 0, r.log);
  assert.equal(at(r.lines, /^systemd-run/), -1, 'no watch of a release that is not served');
});

test('CICD-05@cloud FR 4: the same when the worker and the scheduler fail and the old slot is not ready; and when the proxy cannot even be closed the alert says the failed release may still serve', () => {
  const r = release({ env: { FAIL_ROLES_ONCE: '1', HEALTH_a: 'unhealthy' } });
  assert.equal(r.status, 1, r.log);
  assert.equal(r.live, '');
  assert.match(record(r), /^RECORD failed, previous release not ready; not served \(503\)/);
  const open = release({ env: { FAIL_SMOKE: '1', HEALTH_a: 'unhealthy', FAIL_CLOSE: '1' } });
  assert.equal(open.status, 1, open.log);
  assert.match(record(open), /^RECORD failed: smoke, previous release not ready; the proxy could not be closed/);
  assert.ok(at(open.lines, /^ALERT .*the failed release may still serve/) >= 0, open.log);
});

test('CICD-05@cloud FR 4: the optional alert hook never decides the run — it is called with one line, only when it is an executable, and a failing hook is ignored', () => {
  const src = code(deploy);
  assert.match(src, /if \[ -x "\$app\/alert" \]; then timeout -k 5 30 "\$app\/alert" "\$\*" >\/dev\/null 2>&1 \|\| true; fi/);
  assert.match(code(watchSource), /if \[ -x "\$app\/alert" \]; then timeout -k 5 30 "\$app\/alert" "\$\*" >\/dev\/null 2>&1 \|\| true; fi/);
});

test('CICD-05@cloud FR 6: every text the delivery script can put in the release journal after the lock (a refusal or a result) keeps the alphabet [A-Za-z0-9 ,;:()._/-]; no apostrophe', () => {
  const afterLock = code(deploy).slice(code(deploy).indexOf('journal_open=1'));
  const texts = [...afterLock.matchAll(/\b(?:die|record) "((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
  assert.ok(texts.length >= 20, `found ${texts.length} texts`);
  for (const text of texts) {
    const literal = text.replace(/\$\{[^}]*\}|\$\([^)]*\)|\$[0-9A-Za-z_*@]+/g, 'x'); // values are checked by the workflow's own filter
    assert.match(literal, /^[A-Za-z0-9 ,;:()._/-]*$/, `outside the alphabet: ${text}`);
  }
  assert.match(deploy, /missing \$app\/migrate\.env \(the connection of the migration role, docs\/ops\/server-base\.md\)/);
});
