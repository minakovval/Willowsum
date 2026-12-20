// Release cloud C8a (CICD-07@cloud FR 7, FR 8; ARC-09@cloud FR 4): rotation of the host logs (30 days, a size cap) and the
// weekly scan of the JSON log lines for personal data. The scan script runs against temporary folders with a fake
// journalctl, scanner and alert-send; the detectors and the letter are tested in apps/api/scripts/lib/log-scan.test.ts.
// Synthetic data only; nothing touches a cloud. This file reads infra/ only, never docs/ (the infra job has no docs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const SCAN = path.join(REPO_ROOT, 'infra/server/logs/log-scan');
const NOW = 1_800_000_000;
const DAY = 86400;

test('CICD-07@cloud FR 8: journald keeps the logs 30 days under a size cap, on disk', () => {
  const c = code(read('infra/server/logs/journald-willowsum.conf'));
  assert.match(c, /^\[Journal\]$/m);
  assert.match(c, /^MaxRetentionSec=30day$/m);
  assert.match(c, /^SystemMaxUse=\d+[MG]$/m);
  assert.match(c, /^Storage=persistent$/m);
  // Retention removes whole files: a file spans at most a day, else a month of lines goes at once (or stays 60 days).
  assert.match(c, /^MaxFileSec=1day$/m);
});

test('CICD-07@cloud FR 8: both compose projects send the container output to journald, with a tag; no json-file driver is left', () => {
  for (const [file, tag] of [['infra/server/compose.app.yaml', 'willowsum-app'], ['infra/server/compose.yaml', 'willowsum-proxy']]) {
    const c = code(read(file));
    assert.match(c, new RegExp(`logging:\\n\\s+driver: journald\\n\\s+options:\\n\\s+tag: "?${tag}"?`), file);
    assert.doesNotMatch(c, /json-file/, file);
  }
});

test('CICD-07@cloud FR 8: setup.sh installs the journald file, restarts journald only on a change and fails when the effective setting is not 30 days', () => {
  const s = code(read('infra/server/setup.sh'));
  assert.match(s, /\/etc\/systemd\/journald\.conf\.d\/willowsum\.conf/);
  assert.match(s, /systemctl restart systemd-journald/);
  assert.match(s, /for k in MaxRetentionSec=30day MaxFileSec=1day; do\n\s+systemd-analyze cat-config systemd\/journald\.conf/);
  for (const f of ['logs/journald-willowsum.conf', 'logs/log-scan', 'logs/willowsum-log-scan.service', 'logs/willowsum-log-scan.timer', 'backup/alert-send'])
    assert.ok(s.includes(f), `${f} is checked and installed`);
  assert.match(s, /enable --now willowsum-log-scan\.timer/);
});

test('CICD-07@cloud FR 7: the scan is a weekly timer and a bounded root oneshot with a state of its own', () => {
  const t = code(read('infra/server/logs/willowsum-log-scan.timer'));
  assert.match(t, /^OnCalendar=Mon \d\d:\d\d$/m);
  assert.match(t, /^Persistent=true$/m);
  const u = code(read('infra/server/logs/willowsum-log-scan.service'));
  assert.match(u, /^Type=oneshot$/m);
  assert.match(u, /^ExecStart=\/opt\/willowsum\/log-scan$/m);
  assert.match(u, /^TimeoutStartSec=\d+min$/m);
  assert.match(u, /^StateDirectory=willowsum-log-scan$/m);
  assert.match(u, /^StateDirectoryMode=0700$/m);
  assert.match(u, /^NoNewPrivileges=yes$/m);
});

function sandbox({ scanOut = 'attributes.ws.module:email\n', journalFail = false, scanFail = false, alertFail = false, release = true, state = null, stdinLost = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c8a-'));
  const w = (rel, body, mode) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body, { mode });
  };
  w('bin/journalctl', `#!/usr/bin/env bash\necho "JOURNAL $*" >>"$FAKE_LOG"\n${journalFail ? 'exit 1' : 'echo \'{"event":"x"}\''}\n`, 0o755);
  // The fake scanner answers like scripts/log-scan.ts: `#complete skipped=0` only when stdin ended with the `#end` line.
  w(
    'scan',
    `#!/usr/bin/env bash\n${stdinLost ? ': >"$FAKE_STDIN"' : 'cat >"$FAKE_STDIN"'}\n${scanFail ? 'exit 2' : `printf '%s' "$FAKE_SCAN_OUT"`}\n` +
      `[ "$(tail -n 1 "$FAKE_STDIN")" = "#end" ] && echo '#complete skipped=0'\nexit 0\n`,
    0o755,
  );
  w('alert-send', `#!/usr/bin/env bash\necho "ALERT $*" >>"$FAKE_LOG"\n${alertFail ? 'exit 1' : 'exit 0'}\n`, 0o755);
  if (release) w('app/.env', 'WS_API_IMAGE=synthetic\n');
  if (state !== null) w('own/last-scan', `${state}\n`);
  const run = () =>
    spawnSync('bash', [SCAN], {
      encoding: 'utf8',
      env: {
        PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
        WS_APP_DIR: path.join(root, 'app'),
        WS_LOGSCAN_STATE: path.join(root, 'own'),
        WS_LOGSCAN_NOW: String(NOW),
        WS_LOGSCAN_CMD: path.join(root, 'scan'),
        WS_ALERT_SEND: path.join(root, 'alert-send'),
        FAKE_LOG: path.join(root, 'log'),
        FAKE_STDIN: path.join(root, 'stdin'),
        FAKE_SCAN_OUT: scanOut,
      },
    });
  const lines = () => (fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n') : []);
  const last = () => (fs.existsSync(path.join(root, 'own/last-scan')) ? fs.readFileSync(path.join(root, 'own/last-scan'), 'utf8').trim() : null);
  return { root, run, lines, last, stdin: () => fs.readFileSync(path.join(root, 'stdin'), 'utf8') };
}

test('CICD-07@cloud FR 7: the journal of the app is read for the window since the last scan and piped to the scanner', () => {
  const s = sandbox({ scanOut: '', state: NOW - 3 * DAY });
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.lines(), [`JOURNAL --no-pager -o cat --since @${NOW - 3 * DAY} --until @${NOW} SYSLOG_IDENTIFIER=willowsum-app`]);
  assert.equal(s.stdin(), '{"event":"x"}\n#end\n');
  assert.equal(s.last(), String(NOW));
});

test('CICD-07@cloud FR 7: the first scan, and a state that is no time, look back 7 days', () => {
  for (const state of [null, 'garbage', NOW + 5]) {
    const s = sandbox({ scanOut: '', state });
    assert.equal(s.run().status, 0);
    assert.match(s.lines()[0], new RegExp(`--since @${NOW - 7 * DAY} `));
  }
});

test('CICD-07@cloud FR 7: a finding is one letter whose arguments hold the field and the detector only', () => {
  const s = sandbox({ scanOut: 'attributes.ws.module:email\n_key_:digit-run\n' });
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.lines().filter((l) => l.startsWith('ALERT ')), ['ALERT logpii=attributes.ws.module:email logpii=_key_:digit-run']);
  assert.equal(s.last(), String(NOW));
});

test('CICD-07@cloud FR 7: a scanner line that is not <field>:<detector> never reaches the letter or the journal, and fails the run with the window kept', () => {
  const s = sandbox({ scanOut: 'owner@example.com\nok.field:email\nf:email extra\nf:Email\n', state: NOW - 2 * DAY });
  const r = s.run();
  assert.equal(r.status, 1);
  assert.deepEqual(s.lines().filter((l) => l.startsWith('ALERT ')), ['ALERT logpii=ok.field:email']);
  assert.doesNotMatch(r.stdout + r.stderr, /owner|example/);
  assert.equal(s.last(), String(NOW - 2 * DAY));
});

test('CICD-07@cloud FR 7: a scan whose stdin never reached the scanner is a failure, not a clean week', () => {
  const s = sandbox({ scanOut: '', stdinLost: true, state: NOW - 2 * DAY });
  assert.equal(s.run().status, 1);
  assert.ok(!s.lines().some((l) => l.startsWith('ALERT ')));
  assert.equal(s.last(), String(NOW - 2 * DAY));
});

test('CICD-07@cloud FR 7: a state older than the journal keeps reads at most 30 days back', () => {
  const s = sandbox({ scanOut: '', state: NOW - 40 * DAY });
  assert.equal(s.run().status, 0);
  assert.match(s.lines()[0], new RegExp(`--since @${NOW - 30 * DAY} `));
});

test('CICD-07@cloud FR 7: at most 20 findings reach the letter', () => {
  const out = Array.from({ length: 25 }, (_, i) => `f${i}:email\n`).join('');
  const s = sandbox({ scanOut: out });
  assert.equal(s.run().status, 0);
  const [alert] = s.lines().filter((l) => l.startsWith('ALERT '));
  assert.equal(alert.split(' ').length - 1, 20);
});

test('CICD-07@cloud FR 7: no findings means no letter; the window moves on', () => {
  const s = sandbox({ scanOut: '' });
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!s.lines().some((l) => l.startsWith('ALERT ')));
  assert.equal(s.last(), String(NOW));
});

test('CICD-07@cloud FR 7: a letter that was not sent, a failed journal or a failed scanner fails the run and keeps the window, so the next run reads it again', () => {
  for (const opt of [{ alertFail: true }, { journalFail: true }, { scanFail: true }]) {
    const s = sandbox({ ...opt, state: NOW - 2 * DAY });
    assert.equal(s.run().status, 1, JSON.stringify(opt));
    assert.equal(s.last(), String(NOW - 2 * DAY));
  }
});

test('CICD-07@cloud FR 7: before the first release there is nothing to scan: the run ends well and reads no journal', () => {
  const s = sandbox({ release: false });
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.lines(), []);
});

test('ARC-09@cloud FR 4: the letter goes through the existing alert-send, the host holds no mail key', () => {
  const c = code(read('infra/server/logs/log-scan'));
  assert.match(c, /\/opt\/willowsum\/alert-send/);
  assert.doesNotMatch(c, /WS_MAIL_API_KEY|api\.env|curl|resend/i);
  const compose = code(read('infra/server/compose.app.yaml'));
  assert.match(compose, /^ {2}logscan:\n {4}<<: \*app\n {4}profiles: \["release"\]\n {4}restart: "no"\n {4}entrypoint: \["node"\]/m);
});
