// Release part of infra/server/deploy (the check of the variable files, then from `compose()` on) run against a fake `docker` that logs each call (release
// cloud C5d, C5e; tests cicd05-release-switch.test.mjs, cicd05-smoke-rollback.test.mjs). Synthetic values only: nothing
// reaches a cloud, a registry, Docker or a database.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT } from './hcl.mjs';

export const REPO = 'xx.ocir.io/ns/willowsum/api';
export const OLD = `sha256:${'0a'.repeat(32)}`;
export const NEW = `sha256:${'0b'.repeat(32)}`;
export const deploy = fs.readFileSync(path.join(REPO_ROOT, 'infra/server/deploy'), 'utf8');

const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$T/log"
case "$*" in
  "run --rm --network none "*" module-rules.json") [ -z "$FAIL_MODULES" ] || exit 1; echo '{"modules":{"accounts":{},"erasure-log":{}}}' ;;
  *" run "*restore-point.ts*) [ -z "$FAIL_RP" ] || exit 1; echo "restore point made" ;;
  *" run "*migrate.ts*) [ -z "$FAIL_MIGRATE" ] || exit 1 ;;
  *" run "*smoke-account.ts*) [ -z "$FAIL_SMOKE_ACCOUNT" ] || exit 1 ;;
  *" run "*smoke.ts*) [ -z "$FAIL_SMOKE" ] || exit 1 ;;
  *" ps -q "*) echo "cid-\${@: -1}" ;;
  "inspect -f {{.State.Health.Status}} cid-api-"*) v="HEALTH_\${4#cid-api-}"; echo "\${!v:-healthy}" ;;
  "inspect -f {{.State.Running}} cid-"*)
    n="$(cat "$T/roles" 2>/dev/null || echo 0)"; echo $((n + 1)) >"$T/roles"
    if [ -n "$FAIL_ROLES_ONCE" ] && [ "$n" -lt 1 ]; then echo false; else echo true; fi ;;
  "exec willowsum-caddy caddy reload"*) printf 'route: %s\\n' "$(grep -o 'api-[ab]' "$T/proxy/upstream/active.caddy")" >>"$T/log"; [ -z "$FAIL_RELOAD" ] || exit 1; if [ -n "$FAIL_CLOSE" ] && grep -q 'Not deployed' "$T/proxy/upstream/active.caddy"; then exit 1; fi ;;
esac
exit 0
`;

const routeFile = (slot) => (slot ? `reverse_proxy api-${slot}:8080 {\n\tlb_try_duration 10s\n}\n` : 'respond "Not deployed" 503\n');
const readIf = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

/**
 * Runs the release part with the fake docker. `slot` is the live slot of the proxy route ('' = none); `files` are extra
 * files of /opt/willowsum/app (e.g. a stale `slot`, `previous`). Returns the call log, the exit status and the files.
 */
export function release({ action = 'release', tag = 'abcdef0', digest = NEW, previous = `abc1234 ${OLD}`, slot = 'a', files = {}, links = {}, env = {} } = {}) {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'c5e-'));
  const bin = path.join(T, 'bin');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(T, 'app'));
  fs.mkdirSync(path.join(T, 'proxy/upstream'), { recursive: true });
  fs.writeFileSync(path.join(T, 'proxy/upstream/active.caddy'), routeFile(slot));
  for (const [name, text] of Object.entries(files)) if (text !== null) fs.writeFileSync(path.join(T, 'app', name), text);
  for (const [name, target] of Object.entries(links)) fs.symlinkSync(target, path.join(T, 'app', name));
  fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
  // #2191: /opt/willowsum/db-logins of the server; the fake logs the call (FAIL_DB_CHECK and FAIL_DB_LOGINS make it fail).
  fs.writeFileSync(path.join(bin, 'db-logins'), `#!/bin/sh
printf 'db-logins %s\\n' "$*" >>"$T/log"
if [ "$1" = check ] && [ -n "$FAIL_DB_CHECK" ]; then echo "ERROR: $FAIL_DB_CHECK" >&2; exit 1; fi
if [ "$1" = new ] && [ -n "$FAIL_DB_LOGINS" ]; then exit 1; fi
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  // C5e part 3: the 5xx watch is started as a unit of its own; the fake only logs the call (FAIL_WATCH makes it fail).
  fs.writeFileSync(path.join(bin, 'systemd-run'), '#!/bin/sh\nprintf "systemd-run %s\\n" "$*" >>"$T/log"\n[ -z "$FAIL_WATCH" ]\n', { mode: 0o755 });
  const part = deploy.slice(deploy.indexOf('\ncompose() {'));
  assert.ok(part.length > 100, 'the release part is in the delivery script');
  // The check of the variable files stands before the release part, with the other preflight checks.
  const checks = deploy.slice(deploy.indexOf('\nenv_comment='), deploy.indexOf('\n# end of the variable files check\n'));
  assert.ok(checks.includes('check_env_file worker.env'), 'the check of the variable files is in the delivery script');
  const script = [
    'set -euo pipefail',
    `app='${T}/app'; proxy='${T}/proxy'; repo='${REPO}'; action='${action}'; tag='${tag}'; digest='${digest}'; previous='${previous}'; restore=''`,
    `prev_tag="\${previous%% *}"; smoke='-'`,
    `db_logins='${bin}/db-logins'`,
    `say() { :; }; registry_login() { :; }; check_tag() { :; }`,
    `record() { printf 'STATE smoke=%s digest=%s\\nRECORD %s restore=%s\\n' "$smoke" "$digest" "$1" "\${restore:--}" >>"$T/log"; }`,
    `die() { record "refused: $*"; exit 1; }`,
    `alert() { printf 'ALERT %s\\n' "$*" >>"$T/log"; printf '%s %s\\n' "\${WS_ALERT_KIND:-}" "\${WS_ALERT_TAG:-}" >>"$T/kinds"; }`,
    checks,
    part,
  ].join('\n');
  const r = spawnSync('bash', ['-c', script], { env: { PATH: `${bin}:${process.env.PATH}`, T, ...env }, encoding: 'utf8' });
  const log = readIf(path.join(T, 'log'));
  const kinds = readIf(path.join(T, 'kinds')).trim().split('\n').filter(Boolean); // C8b: the kind and tag each alert call carried
  const route = fs.readFileSync(path.join(T, 'proxy/upstream/active.caddy'), 'utf8');
  const state = {
    env: readIf(path.join(T, 'app/.env')),
    current: readIf(path.join(T, 'app/current')),
    previousFile: readIf(path.join(T, 'app/previous')),
    slotFile: fs.existsSync(path.join(T, 'app/slot')),
    route,
    live: (route.match(/^reverse_proxy api-([ab]):8080 \{$/m) ?? [])[1] ?? '',
  };
  fs.rmSync(T, { recursive: true });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, log, kinds, lines: log.trim().split('\n'), ...state };
}

export const at = (lines, re) => lines.findIndex((l) => re.test(l));
