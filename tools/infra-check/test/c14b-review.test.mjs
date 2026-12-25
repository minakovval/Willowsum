// Створено: 2026-12-20 · Оновлено: 2026-12-21
// C14b (release cloud; NFR-18 checklist for the deployed stack, CICD-08, CICD-09): properties the internal security review
// found missing or unpinned in the server and pipeline code. The review itself is docs/ops/security-review-cloud.md (its
// test: tools/pr-rules/test/c14b-review-docs.test.mjs, because the infra job reads nothing under docs/, ci-paths.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { REPO_ROOT } from '../lib/hcl.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const stripHash = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const WF_DIR = path.join(REPO_ROOT, '.github/workflows');
const workflows = fs.readdirSync(WF_DIR).filter((n) => n.endsWith('.yml')).sort().map((name) => ({ name, text: fs.readFileSync(path.join(WF_DIR, name), 'utf8') }));

/** Lines of every `run:` or `script:` block (and single-line form) of a workflow that hold a `${{ … }}` expression
 * (`script:` is the code of actions/github-script, the same injection path as a shell script). */
export function expressionsInRun(text) {
  const out = [];
  let inRun = false;
  let indent = 0;
  text.split('\n').forEach((line, i) => {
    const m = /^(\s*)(- )?(?:run|script):\s*(.*)$/.exec(line);
    if (m) {
      indent = m[1].length + (m[2] ? 2 : 0);
      inRun = /^[|>][-+]?$|^$/.test(m[3]);
      if (!inRun && m[3].includes('${{')) out.push(i + 1);
      return;
    }
    if (!inRun) return;
    if (line.trim() && line.length - line.trimStart().length <= indent) {
      inRun = false;
      return;
    }
    if (line.includes('${{') && !line.trim().startsWith('#')) out.push(i + 1);
  });
  return out;
}

/** Jobs of a workflow (children of the top-level `jobs:`) with their text. */
export function jobsOf(text) {
  const body = text.split(/^jobs:\s*$/m)[1] ?? '';
  return [...body.matchAll(/^ {2}([A-Za-z0-9_-]+):\n((?: {4}.*\n|\s*\n)+)/gm)].map((m) => ({ name: m[1], text: m[2] }));
}

test('NFR-18 checklist, pipeline: no workflow puts an expression inside a run: script (event and input values go through env:)', () => {
  for (const { name, text } of workflows) assert.deepEqual(expressionsInRun(text), [], `${name}: a \${{ }} inside run: is a script-injection path`);
  // The check sees what it must: single-line and block forms, and ignores comments.
  assert.deepEqual(expressionsInRun('    steps:\n      - run: echo ${{ inputs.x }}\n'), [2]);
  assert.deepEqual(expressionsInRun('      - name: a\n        run: |\n          echo "${{ github.event.pull_request.title }}"\n          # ${{ x }}\n        env:\n          A: ${{ y }}\n'), [3]);
  assert.deepEqual(expressionsInRun('        run: |\n          echo ok\n        env:\n          A: ${{ y }}\n'), []);
  assert.deepEqual(expressionsInRun('        with:\n          script: |\n            core.info("${{ github.event.pull_request.title }}")\n'), [3]);
});

test('NFR-18 checklist, pipeline: no workflow is triggered by pull_request_target (a PR head with the base repository token and secrets)', () => {
  for (const { name, text } of workflows) {
    const on = stripHash(text);
    assert.doesNotMatch(on, /^\s*pull_request_target\s*:|^on:.*\bpull_request_target\b|^\s*-\s*pull_request_target\s*$/m, `${name}: pull_request_target`);
  }
});

test('NFR-18 checklist, pipeline: the default token of no workflow writes, and every job has a time limit', () => {
  for (const { name, text } of workflows) {
    const top = /^permissions:(?: \{\})?\s*\n((?: {2}[^\n]*\n)*)/m.exec(text);
    assert.ok(top, `${name}: a top-level permissions block (a job asks for what it needs)`);
    assert.doesNotMatch(top[1], /: write/, `${name}: the default token of the workflow never writes`);
    assert.doesNotMatch(stripHash(text), /permissions:\s*write-all/, name);
    const jobs = jobsOf(text);
    assert.ok(jobs.length > 0, `${name}: jobs found`);
    for (const j of jobs) assert.match(j.text, /^ {4}timeout-minutes: \d+/m, `${name}/${j.name}: timeout-minutes`);
  }
  assert.deepEqual(jobsOf('name: x\njobs:\n  a:\n    runs-on: u\n    timeout-minutes: 5\n  b:\n    runs-on: u\n').map((j) => j.name), ['a', 'b']);
});

test('NFR-18 checklist, pipeline: every checkout drops the token from the checkout, and a workflow_run job never checks out the PR head', () => {
  for (const { name, text } of workflows) {
    const checkouts = [...text.matchAll(/uses: actions\/checkout@[0-9a-f]{40}[^\n]*\n((?: {8,}[^\n]*\n)*)/g)];
    for (const m of checkouts) assert.match(m[1], /persist-credentials: false/, `${name}: checkout keeps the token`);
    if (/^\s*workflow_run:/m.test(text)) {
      assert.doesNotMatch(stripHash(text), /workflow_run\.(head_sha|head_branch|head_repository)/, `${name}: a workflow_run job runs default-branch code only`);
      for (const m of checkouts) assert.match(m[1], /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/, `${name}: checkout of the default branch`);
    }
  }
});

test('NFR-18 checklist, server: the proxy limits slow clients (header timeout and idle timeout), without cutting uploads or downloads', () => {
  const caddy = stripHash(read('infra/server/Caddyfile'));
  const block = /timeouts \{([^}]*)\}/.exec(caddy)?.[1] ?? '';
  const sec = (k) => Number(new RegExp(`^\\s*${k}\\s+(\\d+)s\\s*$`, 'm').exec(block)?.[1] ?? NaN);
  assert.ok(sec('read_header') <= 30, 'a header timeout of at most 30 s');
  const idle = /^\s*idle\s+(\d+)(s|m)\s*$/m.exec(block);
  assert.ok(idle && Number(idle[1]) * (idle[2] === 'm' ? 60 : 1) <= 300, 'an idle timeout of at most 5 minutes');
  assert.doesNotMatch(block, /^\s*(read_body|write)\b/m, 'no body or write timeout: slow connections of people must finish');
  assert.match(caddy, /servers \{[^]*timeouts \{/, 'the timeouts are a server option');
});

test('NFR-18 checklist, server: every container of both projects drops all capabilities, forbids new privileges and has a process limit; none is privileged, shares the host or mounts the Docker socket', () => {
  const app = stripHash(read('infra/server/compose.app.yaml'));
  const proxy = stripHash(read('infra/server/compose.yaml'));
  const base = /x-app: &app\n([^]*?)\nx-api:/.exec(app)?.[1] ?? '';
  for (const [label, text] of [['app base', base], ['proxy', proxy]]) {
    assert.match(text, /cap_drop:\n\s+- ALL/, `${label}: cap_drop ALL`);
    assert.match(text, /no-new-privileges:true/, `${label}: no-new-privileges`);
    assert.match(text, /pids_limit: (\d+)/, `${label}: a process limit`);
    assert.ok(Number(/pids_limit: (\d+)/.exec(text)[1]) <= 1024, `${label}: the limit is a limit`);
    assert.match(text, /read_only: true/, `${label}: read-only root`);
  }
  for (const [label, text] of [['app', app], ['proxy', proxy]]) {
    assert.doesNotMatch(text, /privileged:|network_mode:|pid: *host|ipc: *host|docker\.sock|devices:|user: *["']?(root|0)/, `${label}: no privilege or host sharing`);
  }
  assert.doesNotMatch(app, /^\s+ports:/m, 'the application publishes no port');
  // Every service of the application takes the base (so the limits above reach it).
  const services = /^services:\n([^]*?)^networks:/m.exec(app)?.[1] ?? '';
  const names = [...services.matchAll(/^ {2}([a-z-]+):\n((?: {4}.*\n|\s*\n)+)/gm)];
  assert.ok(names.length >= 7, 'api-a, api-b, worker, scheduler, release, smoke, alert, logscan');
  for (const [, n, body] of names) assert.match(body, /<<: \*(app|api)\b/, `${n}: takes the base of the application`);
});

test('NFR-18 checklist, server: setup.sh warns when SSH allows keyboard-interactive login or a root login with a password (port 22 is open to the internet)', () => {
  const setup = stripHash(read('infra/server/setup.sh'));
  // Run the script's own SSH checks against a stub `sshd -T` and count the warnings for each setting.
  const raw = read('infra/server/setup.sh');
  const start = raw.indexOf('if [ "$(sshd -T');
  const end = raw.indexOf('esac', raw.indexOf('permitrootlogin')) + 'esac'.length;
  assert.ok(start > 0 && end > start, 'the SSH checks are found in setup.sh');
  const snippet = raw.slice(start, end);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c14b-sshd-'));
  const warnings = (pw, kbd, root) => {
    fs.writeFileSync(path.join(dir, 'sshd'), `#!/bin/sh\nprintf 'port 22\\npasswordauthentication ${pw}\\nkbdinteractiveauthentication ${kbd}\\npermitrootlogin ${root}\\n'\n`, { mode: 0o755 });
    const r = execFileSync('bash', ['-c', `{\n${snippet}\n} 2>&1`], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' });
    return r.split('\n').filter((l) => l.startsWith('WARNING: SSH')).map((l) => l.replace(/^WARNING: SSH (\S+).*/, '$1'));
  };
  try {
    for (const root of ['no', 'prohibit-password', 'without-password']) assert.deepEqual(warnings('no', 'no', root), [], `permitrootlogin ${root}: no warning`);
    assert.deepEqual(warnings('yes', 'no', 'no'), ['password']);
    assert.deepEqual(warnings('no', 'yes', 'no'), ['keyboard-interactive']);
    for (const root of ['yes', 'forced-commands-only', '']) assert.deepEqual(warnings('no', 'no', root), ['root'], `permitrootlogin «${root}» warns`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.doesNotMatch(setup, /sshd_config|systemctl (re)?(start|reload|restart) ssh/, 'the script only reads the SSH settings, it never changes them');
});

test('NFR-18 checklist, server (F6): the proxy reaches the internet through its own bridge, which the metadata guard closes to the instance metadata', () => {
  const proxy = stripHash(read('infra/server/compose.yaml'));
  assert.match(proxy, /^networks:\n {2}default:\n {4}driver_opts:\n {6}com\.docker\.network\.bridge\.name: ws-proxy$/m);
  assert.match(proxy, /^ {4}networks:\n {6}default:\n {8}gw_priority: 1\n {6}app: \{\}$/m, 'the default route of the proxy is its own bridge');
  assert.match(stripHash(read('infra/server/imds-guard')), /^proxy_rule="DOCKER-USER -i ws-proxy -d 169\.254\.169\.254\/32 -p tcp --dport 80 -j REJECT"$/m);
});

test('NFR-18 checklist, server (F6): setup.sh applies the metadata guard on every run, before Docker starts at boot', () => {
  const setup = stripHash(read('infra/server/setup.sh'));
  assert.match(setup, /^systemctl restart willowsum-imds-guard\.service$/m, 'at top level: the proxy rule does not wait for the Run Command user');
  assert.match(setup, /willowsum-imds-guard\.service <<'CONF'\n[^]*?^Before=docker\.service$[^]*?^CONF$/m);
});

test('NFR-18 checklist, server (F6): setup.sh stops with a clear error on a Docker Engine below 28 or a Compose below 2.33.1', () => {
  const raw = read('infra/server/setup.sh');
  const start = raw.indexOf('at_least() {');
  const last = raw.indexOf('at_least "$compose"');
  const end = raw.indexOf('\n', last);
  assert.ok(start > 0 && last > start, 'the version checks are found in setup.sh');
  assert.ok(end < raw.indexOf('docker compose up -d'), 'checked before the proxy is started');
  const snippet = raw.slice(start, end);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c14-docker-'));
  const run = (engine, compose) => {
    fs.writeFileSync(path.join(dir, 'docker'), `#!/bin/sh\ncase "$1" in\n  version) printf '%s\\n' '${engine}' ;;\n  compose) printf '%s\\n' '${compose}' ;;\nesac\n`, { mode: 0o755 });
    const script = `set -euo pipefail\ndie() { printf 'ERROR: %s\\n' "$*"; exit 1; }\n${snippet}\necho ok\n`;
    try {
      return execFileSync('bash', ['-c', script], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' }).trim();
    } catch (e) {
      return e.stdout.trim();
    }
  };
  try {
    for (const [e, c] of [['28.0.0', '2.33.1'], ['29.9.3', 'v5.7.1'], ['28.5.2', '2.100.0']]) assert.equal(run(e, c), 'ok', `${e} ${c}`);
    for (const e of ['27.5.1', '9.0.0', '']) assert.match(run(e, '2.33.1'), /^ERROR: Docker Engine 28\.0 or newer is needed/, `engine «${e}»`);
    for (const c of ['2.33.0', '2.9.0', 'v1.29.2', '']) assert.match(run('28.0.0', c), /^ERROR: Docker Compose 2\.33\.1 or newer is needed/, `compose «${c}»`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Image references of compose `image:` lines and Dockerfile `FROM` lines that are not `name:tag@sha256:<digest>`.
 * A `${…}` reference is set by the delivery script, which takes a digest only; a `FROM <stage>` names an earlier stage;
 * `scratch` is Docker's built-in empty base, not an image of a registry (the `site` stage of the API image, C5). */
export function unpinnedImages(text) {
  const stages = [...text.matchAll(/^FROM\s+\S+\s+AS\s+(\S+)/gim)].map((m) => m[1]);
  return [...text.matchAll(/^(?:\s*image:|FROM(?:\s+--platform=\S+)?)\s+(\S+)/gim)]
    .map((m) => m[1])
    .filter((ref) => !ref.startsWith('${') && ref !== 'scratch' && !stages.includes(ref) && !/^[^\s@]+:[\w][\w.-]*@sha256:[0-9a-f]{64}$/.test(ref));
}

test('NFR-18 checklist, server (F5): every base image of the server and of the API image is pinned by tag and digest', () => {
  const files = ['infra/server/compose.yaml', 'infra/server/compose.app.yaml', 'apps/api/Dockerfile'];
  for (const f of files) assert.deepEqual(unpinnedImages(read(f)), [], f);
  const froms = [...read('apps/api/Dockerfile').matchAll(/^FROM\s+(\S+)/gm)].map((m) => m[1]).filter((ref) => ref !== 'scratch');
  assert.equal(froms.length, 2);
  assert.equal(froms[0], froms[1], 'the build and the runtime stage take the same base');
  // The check rejects what it must.
  const d = 'a'.repeat(64);
  assert.deepEqual(unpinnedImages(`    image: caddy:2.10.2\nFROM node:22-alpine AS deps\nFROM node@sha256:${d}\n`), ['caddy:2.10.2', 'node:22-alpine', `node@sha256:${d}`]);
  assert.deepEqual(unpinnedImages(`FROM node:22-alpine@sha256:${d} AS deps\nFROM deps\n    image: \${WS_API_IMAGE:?x}\n`), []);
});

test('NFR-18 checklist, server (F6): the guard works before Docker made its chain, does not repeat its rule and reports a failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c14-iptables-'));
  // A stand-in for iptables: DOCKER-USER exists only after -N, a rule can be added only to an existing chain.
  fs.writeFileSync(path.join(dir, 'iptables'), `#!/bin/sh
cd '${dir}'
[ ! -f broken ] || exit 4
op=$1; shift
case "$op" in
  -N) [ ! -f chain ] && : >chain ;;
  -C) grep -qxF -- "$*" rules 2>/dev/null ;;
  -I) [ "$1" != DOCKER-USER ] || [ -f chain ] || exit 1; echo "$*" >>rules ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'id'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const run = () => execFileSync('sh', ['infra/server/imds-guard'], { cwd: new URL('../../../', import.meta.url), env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, stdio: 'pipe' });
  try {
    run();
    run();
    assert.equal(fs.readFileSync(path.join(dir, 'rules'), 'utf8'), 'DOCKER-USER -i ws-proxy -d 169.254.169.254/32 -p tcp --dport 80 -j REJECT\n');
    fs.writeFileSync(path.join(dir, 'broken'), '');
    assert.throws(run, 'a rule that cannot be applied is an error, not a silent success');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NFR-18 checklist, server (F6): the guard is applied before the proxy starts, and Docker does not start without it', () => {
  const setup = stripHash(read('infra/server/setup.sh'));
  const applied = setup.indexOf('systemctl restart willowsum-imds-guard.service');
  assert.ok(applied > 0 && applied < setup.indexOf('docker compose up -d'));
  assert.match(setup, /docker\.service\.d\/willowsum-imds-guard\.conf <<'CONF'\n\[Service\]\nExecStartPre=\/opt\/willowsum\/imds-guard\nCONF$/m);
});
