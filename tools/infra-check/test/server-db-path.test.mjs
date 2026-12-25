// Створено: 2026-12-21 · Оновлено: 2026-12-21
// #2177 (release cloud; NFR-18 checklist for the deployed stack, F11 of the security review): the only way from the
// application's containers to PostgreSQL of the server, and nobody else's. The scripts and the setup.sh parts run here
// with stand-ins for docker, iptables, psql and systemctl; the live check is in the PR body.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const setup = read('infra/server/setup.sh');

/** Runs `body` with a temporary folder that holds the stand-in programs (name → sh code) first on PATH. */
function sandbox(stubs, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbpath-'));
  try {
    for (const [name, code] of Object.entries(stubs)) fs.writeFileSync(path.join(dir, name), `#!/bin/sh\ncd '${dir}'\n${code}\n`, { mode: 0o755 });
    const sh = (args, env = {}) => spawnSync('bash', args, { cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...env } });
    const file = (name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8') : '');
    body({ dir, sh, file });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The part of setup.sh from the line that starts with `from` to the next line that is exactly `fi`. */
function setupBlock(from) {
  const start = setup.indexOf(`\n${from}`) + 1;
  assert.ok(start > 0, `setup.sh has «${from}»`);
  return setup.slice(start, setup.indexOf('\nfi\n', start) + 4);
}
const PRELUDE = `set -euo pipefail
log() { printf '== %s\\n' "$*"; }
die() { printf 'ERROR: %s\\n' "$*" >&2; exit 1; }
`;

test('NFR-18 checklist, server (#2177): setup.sh makes the database network once: internal, fixed subnet and bridge, and refuses a different one', () => {
  const block = PRELUDE + setupBlock('db_net=');
  const docker = 'if [ "$2" = inspect ]; then [ -f net ] && cat net; else echo "$*" >>created; fi';
  sandbox({ docker }, ({ dir, sh, file }) => {
    assert.equal(sh(['-c', block]).status, 0);
    assert.equal(file('created'), 'network create --internal --subnet 10.213.0.0/24 --gateway 10.213.0.1 -o com.docker.network.bridge.name=ws-db willowsum-db\n');
    fs.writeFileSync(path.join(dir, 'net'), 'true 10.213.0.0/24 10.213.0.1 ws-db\n');
    fs.rmSync(path.join(dir, 'created'));
    assert.equal(sh(['-c', block]).status, 0);
    assert.equal(file('created'), '', 'a re-run keeps the network');
    for (const other of ['false 10.213.0.0/24 10.213.0.1 ws-db', 'true 172.19.0.0/16 172.19.0.1 ws-db', 'true 10.213.0.0/24 10.213.0.1 br-0']) {
      fs.writeFileSync(path.join(dir, 'net'), `${other}\n`);
      const r = sh(['-c', block]);
      assert.equal(r.status, 1, other);
      assert.match(r.stderr, /willowsum-db is not the one/);
    }
  });
});

/** The PostgreSQL part of setup.sh against a folder in place of /etc/postgresql/16/main. */
function postgresPart(run) {
  const writer = setupBlock('write_if_changed()').split('\n}\n')[0] + '\n}\n';
  const stubs = {
    sysctl: 'echo "$*" >>calls',
    // `restart` puts the listening address into effect, unless the test says PostgreSQL stays on localhost.
    systemctl: 'echo "systemctl $*" >>calls; [ -f deaf ] || : >listening',
    ss: 'echo "LISTEN 0 200 127.0.0.1:5432 0.0.0.0:*"; [ -f listening ] && echo "LISTEN 0 200 10.213.0.1:5432 0.0.0.0:*"; true',
    sudo: `for q; do :; done
case "$q" in
  "show listen_addresses") [ -f listening ] && echo 'localhost,10.213.0.1' || echo localhost ;;
  "select pg_reload_conf()") echo reload >>calls ;;
  *pg_file_settings*) [ -f foreign ] && echo '*' || echo 'localhost,10.213.0.1' ;;
  *pg_hba_file_rules*willowsum_hba.conf*) [ -f widerule ] && echo 1 || echo 0 ;;
  *pg_hba_file_rules*) [ -f badrule ] && echo 1 || echo 0 ;;
esac`,
  };
  sandbox(stubs, ({ dir, sh, file }) => {
    const pg = path.join(dir, 'pg');
    fs.mkdirSync(path.join(pg, 'conf.d'), { recursive: true });
    fs.writeFileSync(path.join(pg, 'pg_hba.conf'), 'local all all peer\n');
    const block = setupBlock('pg=/etc/postgresql/16/main')
      .replace('pg=/etc/postgresql/16/main', `pg='${pg}'`)
      .replaceAll('/etc/sysctl.d/', `${dir}/`);
    run({ dir, file, apply: () => sh(['-c', PRELUDE + writer + block]) });
  });
}

test('NFR-18 checklist, server (#2177): PostgreSQL listens on localhost and the bridge only, and pg_hba lets only the application roles in from that subnet with scram-sha-256', () => {
  postgresPart(({ dir, file, apply }) => {
    assert.equal(apply().status, 0);
    assert.equal(apply().status, 0);
    const conf = file('pg/conf.d/willowsum-app-network.conf');
    assert.match(conf, /^listen_addresses = 'localhost,10\.213\.0\.1'$/m);
    assert.match(conf, /^password_encryption = 'scram-sha-256'$/m);
    const rules = file('pg/willowsum_hba.conf').split('\n').filter((l) => l && !l.startsWith('#'));
    assert.deepEqual(rules.map((l) => l.split(/\s+/)), [['host', 'willowsum', 'ws_migrate,ws_context,ws_probe,/^ws_mod_,/^ws_era_', '10.213.0.0/24', 'scram-sha-256']]);
    assert.equal(file('pg/pg_hba.conf'), 'local all all peer\n\ninclude willowsum_hba.conf\n', 'included once, the rules of the machine untouched');
    assert.match(file('60-willowsum-db.conf'), /^net\.ipv4\.ip_nonlocal_bind = 1$/m, 'PostgreSQL can bind before Docker made the bridge');
    assert.ok(file('calls').includes(`-q -p ${dir}/60-willowsum-db.conf`), 'and the setting is applied now');
  });
});

test('NFR-18 checklist, server (#2177): setup.sh restarts PostgreSQL only while the address is not in effect, and stops when it still is not or a pg_hba line is broken', () => {
  postgresPart(({ dir, file, apply }) => {
    assert.equal(apply().status, 0);
    assert.equal(file('calls').match(/restart postgresql@16-main/g).length, 1);
    assert.equal(apply().status, 0);
    assert.equal(file('calls').match(/restart postgresql@16-main/g).length, 1, 'a re-run reloads');
    assert.match(file('calls'), /^reload$/m);
    fs.writeFileSync(path.join(dir, 'badrule'), '');
    assert.match(apply().stderr, /pg_hba\.conf has a line/);
    fs.rmSync(path.join(dir, 'badrule'));
    fs.writeFileSync(path.join(dir, 'widerule'), '');
    assert.match(apply().stderr, /lets in more than localhost/);
    // A line such as 127.0.0.1/0 opens everything: the netmask is compared with the address (a stubbed psql, so the query text).
    assert.ok(read('infra/server/setup.sh').includes(String.raw`(address not in ('127.0.0.1', '::1') or netmask !~ '^((255\.){3}255|ffff(:ffff){7})$')`), 'netmask');
    fs.rmSync(path.join(dir, 'widerule'));
    fs.writeFileSync(path.join(dir, 'foreign'), '');
    const other = apply();
    assert.equal(other.status, 1, 'an address set elsewhere is refused before the next restart puts it into effect');
    assert.match(other.stderr, /another listen_addresses overrides/);
    fs.rmSync(path.join(dir, 'foreign'));
    fs.rmSync(path.join(dir, 'listening'));
    fs.writeFileSync(path.join(dir, 'deaf'), '');
    const r = apply();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /does not listen on 10\.213\.0\.1:5432/);
  });
});

test('NFR-18 checklist, server (#2177): the firewall lets port 5432 in only from the database bridge and drops the rest, ahead of the rules of the image; a re-run repeats nothing', () => {
  const iptables = `op=$1; shift; chain=$1; shift
case "$op" in
  -N) [ ! -f "c.$chain" ] && : >"c.$chain" ;;
  -F) : >"c.$chain" ;;
  -A) echo "$*" >>"c.$chain" ;;
  -C) grep -qxF -- "$*" "c.$chain" ;;
  -I) { echo "$*"; cat "c.$chain"; } >new; mv new "c.$chain" ;;
  *) exit 2 ;;
esac`;
  sandbox({ iptables }, ({ dir, sh, file }) => {
    fs.writeFileSync(path.join(dir, 'c.INPUT'), '-j REJECT\n');
    assert.equal(sh(['infra/server/db-guard']).status, 0);
    assert.equal(sh(['infra/server/db-guard']).status, 0);
    assert.equal(file('c.INPUT'), '-p tcp --dport 5432 -j WILLOWSUM-DB\n-j REJECT\n');
    assert.equal(file('c.WILLOWSUM-DB'), '-i lo -j RETURN\n-i ws-db -s 10.213.0.0/24 -d 10.213.0.1/32 -j ACCEPT\n-j DROP\n');
  });
  sandbox({ iptables: 'exit 4' }, ({ sh }) => assert.notEqual(sh(['infra/server/db-guard']).status, 0, 'a rule that cannot be applied is an error'));
});

test('NFR-18 checklist, server (#2177): setup.sh installs the firewall of the database, applies it on every run and at boot after the rules of the image', () => {
  assert.match(setup, /willowsum-db-guard\.service <<'CONF'\n\[Unit\][^]*?^After=netfilter-persistent\.service network-pre\.target\nPartOf=netfilter-persistent\.service$[^]*?^ExecStart=\/opt\/willowsum\/db-guard$[^]*?^WantedBy=multi-user\.target\nCONF$/m);
  assert.match(setup, /^systemctl enable willowsum-db-guard\.service >\/dev\/null 2>&1\nsystemctl restart willowsum-db-guard\.service$/m);
  assert.match(setup, /^for f in db-guard db-logins; do\n {2}cmp -s [^\n]*install -o root -g root -m 0755 /m);
});

test('NFR-18 checklist, server (#2177): only the services that connect to the database join its network, without TLS and at its address; the proxy never', () => {
  const compose = read('infra/server/compose.app.yaml').replace(/^\s*#.*\n/gm, '');
  const block = (head) => {
    const m = new RegExp(`^${head}:[^\\n]*\\n((?:(?:    |  (?=  )).*\\n|\\n)*)`, 'm').exec(compose);
    assert.ok(m, head);
    return m[1];
  };
  const api = compose.slice(compose.indexOf('x-api: &api'), compose.indexOf('\nservices:'));
  assert.match(api, /^ {4}<<: \*db-env\n {2}networks:\n {4}- app\n {4}- db$/m);
  assert.match(compose, /^x-db-env: &db-env\n {2}WS_DB_HOST: "10\.213\.0\.1"\n {2}WS_DB_SSL: "false"$/m);
  for (const name of ['worker', 'scheduler']) {
    assert.match(block(`  ${name}`), /^ {4}environment: \*db-env\n {4}networks: \[app, db\]$/m, name);
  }
  assert.match(block('  release'), /^ {4}networks: \[app, db\]$/m);
  // The smoke account command writes through the module roles (CICD-05@cloud FR 4, #2197).
  assert.match(block('  smoke-account'), /^ {4}environment: \*db-env\n {4}networks: \[app, db\]$/m, 'smoke-account');
  for (const name of ['api-a', 'api-b']) assert.match(block(`  ${name}`), /^ {4}<<: \*api\n {4}image: [^\n]+\n$/, `${name} keeps the networks of x-api`);
  for (const name of ['smoke', 'alert', 'logscan']) assert.doesNotMatch(block(`  ${name}`), /networks|db/, name);
  assert.doesNotMatch(compose.slice(compose.indexOf('x-app: &app'), compose.indexOf('x-api: &api')), /- db\b/, 'not every service by default');
  assert.match(compose, /^ {2}db:\n {4}name: willowsum-db\n {4}external: true$/m);
  assert.doesNotMatch(read('infra/server/compose.yaml'), /willowsum-db|ws-db/);
});

const PSQL = `echo "$*" >argv; cat >stdin; [ ! -f refuse ]`;
function logins(env, run) {
  sandbox({ id: 'echo 0', sudo: PSQL }, ({ dir, sh, file }) => {
    fs.writeFileSync(path.join(dir, 'api.env'), env);
    run({ dir, file, apply: () => sh(['infra/server/db-logins'], { WS_APP_DIR: dir }) });
  });
}

test('NFR-18 checklist, server (#2177): db-logins gives the application roles the passwords of api.env, on the input of psql only and without logging the statements', () => {
  const env = '# note\nWS_DB_NAME=willowsum\nWS_DB_PASSWORD_DATA_ERASURE=aaaaaaaaaaaaaaaa1\nWS_DB_CONTEXT_PASSWORD=bbbbbbbbbbbbbbbb2\nWS_DB_PROBE_PASSWORD=cccccccccccccccc3';
  logins(env, ({ file, apply }) => {
    const r = apply();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /== 3 database roles can log in/);
    assert.deepEqual(file('stdin').trimEnd().split('\n'), [
      "SET log_statement = 'none'; SET log_min_error_statement = 'panic'; SET log_min_duration_statement = -1; SET log_min_duration_sample = -1; SET log_transaction_sample_rate = 0; SET password_encryption = 'scram-sha-256'; BEGIN;",
      "ALTER ROLE ws_mod_data_erasure LOGIN PASSWORD 'aaaaaaaaaaaaaaaa1';",
      "ALTER ROLE ws_context LOGIN PASSWORD 'bbbbbbbbbbbbbbbb2';",
      "ALTER ROLE ws_probe LOGIN PASSWORD 'cccccccccccccccc3';",
      'COMMIT;',
    ]);
    assert.equal(file('argv'), '-u postgres psql -Xq -v ON_ERROR_STOP=1 -d willowsum\n');
    assert.doesNotMatch(r.stdout + r.stderr, /aaaa|bbbb|cccc/);
  });
});

test('NFR-18 checklist, server (#2177): db-logins changes no role for a value that could leave its SQL string, a weak one, an odd name or a file without passwords', () => {
  for (const env of [
    "WS_DB_CONTEXT_PASSWORD=aaaaaaaaaaaaaaaa'; ALTER ROLE ws_context SUPERUSER; --\n",
    'WS_DB_CONTEXT_PASSWORD="aaaaaaaaaaaaaaaaaaaa"\n',
    'WS_DB_CONTEXT_PASSWORD=short\n',
    'WS_DB_PASSWORD_X;DROP=aaaaaaaaaaaaaaaaaaaa\n',
    'WS_DB_NAME=willowsum\n',
  ]) {
    logins(env, ({ file, apply }) => {
      const r = apply();
      assert.equal(r.status, 1, env);
      assert.equal(file('argv'), '', `psql not called: ${env}`);
      assert.doesNotMatch(r.stderr, /aaaa/);
    });
  }
});

test('NFR-18 checklist, server (#2177): db-logins fails when the database refuses the change and when not run as root', () => {
  logins('WS_DB_CONTEXT_PASSWORD=aaaaaaaaaaaaaaaaaaaa\n', ({ dir, apply }) => {
    fs.writeFileSync(path.join(dir, 'refuse'), '');
    const r = apply();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /a role could not be changed/);
    fs.writeFileSync(path.join(dir, 'id'), '#!/bin/sh\necho 1000\n', { mode: 0o755 });
    assert.match(apply().stderr, /run as root/);
  });
});

// #2191: the two modes the delivery uses. The fake `sudo -u postgres psql` answers the list of roles that can log in from the
// file `login` (or, asked for NOT rolcanlogin, from `nologin`); the fake `psql` of the login check accepts the pairs
// «role:password» of the file `accepted`. Synthetic values only.
const ROLES_PSQL = `case "$*" in
  *'NOT rolcanlogin'*) [ ! -f refuse ] || exit 1; cat nologin ;;
  *rolcanlogin*) [ ! -f refuse ] || exit 1; cat login ;;
  *) echo "$*" >argv; cat >stdin ;;
esac`;
const TRY_PSQL = `echo "$*" >>tried; for a; do [ "$p" = -U ] && role="$a"; p="$a"; done; grep -qxF "$role:$PGPASSWORD" accepted`;
const ENV_2191 = 'WS_DB_PASSWORD_ACCOUNTS=aaaaaaaaaaaaaaaa1\nWS_DB_PASSWORD_ERASURE_LOG=dddddddddddddddd4\nWS_DB_CONTEXT_PASSWORD=bbbbbbbbbbbbbbbb2\nWS_DB_PROBE_PASSWORD=cccccccccccccccc3\n';
const ACCEPTED = 'ws_mod_accounts:aaaaaaaaaaaaaaaa1\nws_mod_erasure_log:dddddddddddddddd4\nws_context:bbbbbbbbbbbbbbbb2\nws_probe:cccccccccccccccc3\n';
const ALL_ROLES = 'ws_mod_accounts\nws_mod_erasure_log\nws_context\nws_probe\n';
function modes({ env = ENV_2191, login = ALL_ROLES, nologin = '', accepted = ACCEPTED }, run) {
  sandbox({ id: 'echo 0', sudo: ROLES_PSQL, psql: TRY_PSQL }, ({ dir, sh, file }) => {
    for (const [name, text] of Object.entries({ 'api.env': env, login, nologin, accepted })) fs.writeFileSync(path.join(dir, name), text);
    run({ dir, file, db: (...args) => sh(['infra/server/db-logins', ...args], { WS_APP_DIR: dir }) });
  });
}
const silent = (r) => assert.doesNotMatch(r.stdout + r.stderr, /aaaa|bbbb|cccc|dddd/, 'no value in the output');

test('CICD-05@cloud FR 4, #2191: db-logins check accepts api.env when every role that can log in takes its password, with no password on a command line and no change', () => {
  modes({}, ({ file, db }) => {
    const r = db('check', 'accounts', 'erasure-log');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(file('tried').trim().split('\n').length, 4);
    assert.match(file('tried'), /^-w -XAtc select 1 -h 10\.213\.0\.1 -U ws_mod_erasure_log -d willowsum$/m);
    assert.doesNotMatch(file('tried'), /aaaa|bbbb|cccc|dddd/);
    assert.equal(file('argv'), '', 'nothing is altered');
    silent(r);
  });
  // Before the first delivery, or for a new module, the role cannot log in yet: nothing is tried for it.
  modes({ login: 'postgres\nws_migrate\n', accepted: '' }, ({ file, db }) => {
    assert.equal(db('check', 'accounts', 'erasure-log').status, 0);
    assert.equal(file('tried'), '');
  });
});

test('CICD-05@cloud FR 4, #2191: db-logins check names the variables api.env lacks, never a value', () => {
  modes({ env: 'WS_DB_PASSWORD_ACCOUNTS=aaaaaaaaaaaaaaaa1\nWS_DB_CONTEXT_PASSWORD=bbbbbbbbbbbbbbbb2\n' }, ({ file, db }) => {
    const r = db('check', 'accounts', 'erasure-log');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^ERROR: api\.env has no WS_DB_PROBE_PASSWORD WS_DB_PASSWORD_ERASURE_LOG \(docs\/ops\/server-base\.md, section 5\)$/m);
    assert.equal(file('tried'), '');
    silent(r);
  });
});

test('CICD-05@cloud FR 4, #2191: db-logins check refuses a changed password of a role that can log in, and says what to run', () => {
  modes({ accepted: ACCEPTED.replace('cccccccccccccccc3', 'oldoldoldoldoldold') }, ({ file, db }) => {
    const r = db('check', 'accounts', 'erasure-log');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^ERROR: the database refuses WS_DB_PROBE_PASSWORD of api\.env: after a password change run sudo \/opt\/willowsum\/db-logins, then deliver again$/m);
    assert.equal(file('argv'), '');
    silent(r);
  });
});

test('CICD-05@cloud FR 4, #2191: db-logins check fails closed — unreadable roles, no module list, an odd module name or mode', () => {
  modes({}, ({ dir, db }) => {
    assert.match(db('check').stderr, /usage: db-logins check/);
    assert.match(db('check', 'x;y').stderr, /unexpected module name/);
    assert.match(db('rotate').stderr, /usage: db-logins/);
    fs.writeFileSync(path.join(dir, 'refuse'), '');
    for (const args of [['check', 'accounts'], ['new']]) {
      const r = db(...args);
      assert.equal(r.status, 1, args[0]);
      assert.match(r.stderr, /the database roles cannot be read/);
    }
  });
});

test('CICD-05@cloud FR 4, #2191: db-logins new gives a login only to the roles that have none, so a password a live release uses never changes', () => {
  modes({ nologin: 'ws_mod_erasure_log\nws_migrate_other\n' }, ({ file, db }) => {
    const r = db('new');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /== 1 database roles can log in/);
    assert.deepEqual(file('stdin').match(/ALTER ROLE [a-z_]+/g), ['ALTER ROLE ws_mod_erasure_log']);
    assert.equal(file('argv'), '-u postgres psql -Xq -v ON_ERROR_STOP=1 -d willowsum\n');
    silent(r);
  });
  modes({}, ({ file, db }) => {
    const r = db('new');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /== 0 database roles can log in/);
    assert.equal(file('argv'), '', 'no change is asked of the database');
  });
});

test('CICD-05@cloud FR 4, #2191: db-logins keeps a «=» at the end of a value, so the role gets and is checked with the very password of api.env', () => {
  const env = ENV_2191.replace('aaaaaaaaaaaaaaaa1', 'aaaaaaaaaaaaaaaa1=');
  modes({ env, accepted: ACCEPTED.replace('aaaaaaaaaaaaaaaa1', 'aaaaaaaaaaaaaaaa1=') }, ({ file, db }) => {
    const checked = db('check', 'accounts', 'erasure-log');
    assert.equal(checked.status, 0, checked.stderr);
    const r = db();
    assert.equal(r.status, 0, r.stderr);
    assert.match(file('stdin'), /ALTER ROLE ws_mod_accounts LOGIN PASSWORD 'aaaaaaaaaaaaaaaa1=';/);
    silent(r);
  });
  // A line with no «=» is no value, however long its name.
  modes({ env: 'WS_DB_CONTEXT_PASSWORD\n' }, ({ db }) => assert.match(db().stderr, /^ERROR: WS_DB_CONTEXT_PASSWORD: at least 16 characters/m));
});
