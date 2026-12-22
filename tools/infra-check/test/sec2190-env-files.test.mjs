// #2190, review of PR #2243: `docker compose` quotes a line it cannot parse, and the delivery workflow prints that output
// in a public log. Every variable file of compose.app.yaml is checked first; a refusal names the file and the line only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';
import { deploy, OLD, release } from '../lib/release-harness.mjs';

const CANARY = ['canary', '2243'].join('-');
const URL_ = `postgres://ws_migrate:${CANARY}@10.213.0.1:5432/willowsum`;
const GOOD = {
  'api.env': [
    '# configuration', '', 'WS_DB_NAME=willowsum', `WS_DB_PASSWORD_IDENTITY=${CANARY}`,
    `WS_FILE_LINK_KEY=${['c3ludGhl', 'dGlj+a2V5', 'c3ludGhldGlj='].join('/')}`,
    'WS_MAIL_FROM=Willowsum <no-reply@example.org>', 'WS_MAIL_FROM=Верба <no-reply@example.org>',
    'WS_SIGNUP_ALLOWLIST=a@example.org, b+c@example.org', 'WS_ALERT_EMAIL=a@example.org',
    'WS_WEB_ORIGIN=https://example.org', 'WS_ALLOWED_ORIGINS=https://a.example.org,https://b.example.org:8443',
    'WS_OTLP_ENDPOINT=https://otlp.example.org/v1?a=1&b=%20#c', `WS_OTLP_AUTHORIZATION=Basic ${CANARY}==`, 'WS_COMMIT=',
  ],
  'migrate.env': [`DATABASE_URL=${URL_}`],
  'smoke.env': ['WS_SMOKE_EMAIL=smoke@example.org', `WS_SMOKE_PASSWORD=${CANARY}`],
  'worker.env': ['# worker only', `WS_ERASURE_ADMIN_URL=${URL_}`],
};
const files = (over = {}) => ({ ...Object.fromEntries(Object.entries(GOOD).map(([n, l]) => [n, `${l.join('\n')}\n`])), previous: `abc1234 ${OLD}\n`, ...over });
// One good line first, so the bad one is line 2.
const bad = (name, value) => {
  const line = `${name}=${value}`;
  return [
    `"${line}"`, `"${line}`, `'${line}'`, `${name}="${value}"`, `${name}='${value}'`, `${name}="${value}`,
    `${name.replace('_', ' ')}=${value}`, `${name} =${value}`, `${name}= ${value}`, `${name}=${value} `, ` ${line}`,
    value, `export ${line}`, `${line}$x`, `${line}\${`, `${line}\`x\``, `${line}\\n`, `${line}\r`, `${line}\tx`, `# c\r`,
    `${line}"x`, `${line}'x`, `${line}\0x`, `\ufeff${line}`,
  ];
};
const output = (r) => r.stdout + r.stderr + r.log;
const rollback = { action: 'rollback', tag: 'abc1234', digest: '', previous: `abcdef0 sha256:${'0b'.repeat(32)}`, slot: 'b' };

for (const [file, name, value] of [
  ['api.env', 'WS_DB_PASSWORD_IDENTITY', CANARY], ['migrate.env', 'DATABASE_URL', URL_],
  ['smoke.env', 'WS_SMOKE_PASSWORD', CANARY], ['worker.env', 'WS_ERASURE_ADMIN_URL', URL_],
]) {
  test(`#2190: a malformed line of ${file} refuses a release and a manual rollback before docker; the file and line are named, no value and no variable`, () => {
    for (const line of bad(name, value)) {
      for (const run of [{}, rollback]) {
        const r = release({ ...run, files: files({ [file]: `# first\n${line}\n` }) });
        const what = JSON.stringify(line);
        assert.equal(r.status, 1, what);
        assert.ok(r.log.includes(`RECORD refused: ${file} is malformed at line 2 (`), `${what}: ${r.log}`);
        assert.deepEqual(r.lines.filter((l) => !/^(STATE|RECORD) /.test(l)), [], `docker is not called: ${what}`);
        assert.ok(!output(r).includes(CANARY), what);
        assert.ok(!output(r).includes(name), what);
      }
    }
  });

  test(`#2190: a ${file} that cannot be read (not a regular file) is refused before docker`, () => {
    // A dangling link: unreadable for root too.
    const r = release({ files: files({ [file]: null }), links: { [file]: '/nonexistent/x' } });
    assert.equal(r.status, 1, r.log);
    assert.ok(r.log.includes(`RECORD refused: ${file} cannot be read`), r.log);
    assert.doesNotMatch(r.log, /^(compose|pull) /m);
  });
}

test('#2190: well-formed files (every kind of value of api.env) are delivered and rolled back, and no value is printed', () => {
  for (const run of [{}, rollback]) {
    const r = release({ ...run, files: files() });
    assert.equal(r.status, 0, r.stderr + r.log);
    assert.match(r.log, /^compose /m);
    assert.ok(!output(r).includes(CANARY));
  }
});

test('#2190: a migrate.env without a non-empty DATABASE_URL is refused', () => {
  for (const text of ['', '# nothing\n', 'DATABASE_URL=\n', `DATABASE_URL=${URL_}\nDATABASE_URL=\n`, `OTHER=${URL_}\n`]) {
    const r = release({ files: files({ 'migrate.env': text }) });
    assert.equal(r.status, 1, JSON.stringify(text));
    assert.ok(r.log.includes('RECORD refused: migrate.env has no DATABASE_URL'), r.log);
    assert.doesNotMatch(r.log, /^(compose|pull) /m);
    assert.ok(!output(r).includes(CANARY));
  }
});

test('#2190: the check covers every env file compose.app.yaml names and stands before the watch is stopped and before docker', () => {
  const compose = fs.readFileSync(path.join(REPO_ROOT, 'infra/server/compose.app.yaml'), 'utf8');
  const named = new Set([...compose.matchAll(/path: \.\/([\w.-]+)/g)].map((m) => m[1]));
  assert.deepEqual([...deploy.matchAll(/^check_env_file ([\w.-]+) /gm)].map((m) => m[1]).sort(), [...named].sort());
  const end = deploy.indexOf('\n# end of the variable files check\n');
  assert.ok(end > deploy.indexOf('\njournal_open=1'), 'a refusal is a journal line');
  for (const later of ['systemctl stop willowsum-watch >', '/opt/willowsum/imds-guard >', '\nregistry_login\n', '\nsave_env\n'])
    assert.ok(deploy.indexOf(later) > end, later);
});

const compose = spawnSync('docker', ['compose', 'version']).status === 0;
test('#2190: the real Compose reads the allowed lines without an error that would quote them', { skip: !compose }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envf-'));
  const lines = [...Object.values(GOOD).flat(), '  # indented', '   ', 'A=# x', 'B=x # y', 'C=a=b;c|d&e<f>g(h)*i?j[k]{l}!m~n^o', '_D=1'];
  fs.writeFileSync(path.join(dir, 'x.env'), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'compose.yaml'), 'services:\n  a:\n    image: x\n    env_file: [./x.env]\n');
  const r = spawnSync('docker', ['compose', '-f', path.join(dir, 'compose.yaml'), 'config', '--format', 'json'], { encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stderr.includes(CANARY), r.stderr);
  const env = JSON.parse(r.stdout).services.a.environment;
  assert.equal(env.WS_MAIL_FROM, 'Верба <no-reply@example.org>');
  assert.equal(env.WS_OTLP_AUTHORIZATION, `Basic ${CANARY}==`);
});
