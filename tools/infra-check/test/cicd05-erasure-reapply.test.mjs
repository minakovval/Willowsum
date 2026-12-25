// NFR-16@cloud FR 9 (#2266): the erasures are repeated after a restore from the delivered API image, by the owner's hand
// only. What the image holds is read from its Dockerfile, what the command imports from the sources themselves, and
// the service from `docker compose config` (no daemon needed) with synthetic files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const compose = read('infra/server/compose.app.yaml');
const hasCompose = spawnSync('docker', ['compose', 'version']).status === 0;
if (process.env.CI && !hasCompose) throw new Error('docker compose is not installed: the erasure service tests would be skipped');

/** Every file the final stage of the image copies from the build context, as repository paths. */
function imageFiles() {
  const stage = read('apps/api/Dockerfile').split(/^FROM /m).at(-1);
  const files = new Set();
  const add = (rel) => {
    if (fs.statSync(path.join(REPO_ROOT, rel)).isDirectory())
      for (const name of fs.readdirSync(path.join(REPO_ROOT, rel))) add(`${rel}/${name}`);
    else files.add(rel);
  };
  for (const [, args] of stage.matchAll(/^COPY (?!--)(.+)$/gm)) {
    const words = args.trim().split(/\s+/);
    const destination = words.pop();
    for (const source of words) {
      add(source);
      // The workspace layout is kept: a file lands at its repository path under /app.
      assert.ok(path.posix.normalize(destination).replace(/\/$/, '') === (destination.endsWith('/') && fs.statSync(path.join(REPO_ROOT, source)).isFile() ? path.posix.dirname(source) : source), `${source} -> ${destination}`);
    }
  }
  return files;
}

const packageOf = (rel) => (rel.startsWith('packages/domain-kernel/') ? 'packages/domain-kernel' : 'apps/api');
const dependencies = (dir) => Object.keys(JSON.parse(read(`${dir}/package.json`)).dependencies ?? {});

/** The import closure of `entry`: every repository file it loads, and every package it names with the file that does. */
function closure(entry) {
  const files = new Set();
  const packages = new Map();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop();
    if (files.has(file)) continue;
    files.add(file);
    if (!/\.[cm]?[jt]s$/.test(file)) continue;
    const source = read(file).replace(/\/\*[^]*?\*\/|^\s*\/\/.*$/gm, '');
    // Node's type stripping drops `import type` and `export type … from` whole; every other form is loaded.
    const specifiers = [
      ...source.matchAll(/^\s*(?:import|export)\s+(?!type\s)(?:[\w*{}\s,$]+?\sfrom\s+)?["']([^"']+)["']/gm),
      ...source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
      // A file read next to the module (module-rules.json).
      ...source.matchAll(/new URL\(\s*["'](\.[^"']*\.\w+)["']\s*,\s*import\.meta\.url\s*\)/g),
    ].map((m) => m[1]);
    for (const specifier of specifiers) {
      if (specifier.startsWith('.')) queue.push(path.posix.join(path.posix.dirname(file), specifier));
      else if (specifier.startsWith('node:') || builtinModules.includes(specifier)) continue;
      else {
        const name = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
        packages.set(`${packageOf(file)} ${name}`, file);
        if (name === '@willowsum/domain-kernel') queue.push('packages/domain-kernel/src/index.ts');
      }
    }
  }
  return { files, packages };
}

const block = () => /^ {2}erasure:\n((?: {4}.*\n)+)/m.exec(compose)?.[1] ?? '';
const entry = () => {
  const script = /^ {4}entrypoint: \["node", "([^"]+)"\]$/m.exec(block())?.[1];
  assert.ok(script, 'the erasure service names its script');
  return `apps/api/${script}`;
};

test('NFR-16@cloud FR 9 (#2266): the command of the erasure service is in the image with everything it imports', () => {
  const inImage = imageFiles();
  const { files, packages } = closure(entry());
  assert.ok(files.size > 50 && files.has('apps/api/module-rules.json'), `the closure is followed: ${files.size} files`);
  assert.deepEqual([...files].filter((f) => !inImage.has(f)), [], 'not copied by apps/api/Dockerfile');
  assert.deepEqual(
    [...packages.keys()].filter((key) => !dependencies(key.split(' ')[0]).includes(key.split(' ')[1])),
    [],
    'not a production dependency (the image installs with --prod)',
  );
});

test('NFR-16@cloud FR 9 (#2266): the erasure service is one-off, on the app and db networks, in the live image, with api.env and then migrate.env', () => {
  assert.match(block(), /^ {4}profiles: \["release"\]$/m, 'never started by `up`');
  assert.match(block(), /^ {4}restart: "no"$/m);
  assert.match(block(), /^ {4}networks: \[app, db\]$/m);
  assert.doesNotMatch(block(), /image:|worker\.env|smoke\.env/);
});

test('NFR-16@cloud FR 9 (#2266): the migration connection comes from migrate.env and reaches no process of the application', { skip: !hasCompose }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws2266-'));
  fs.writeFileSync(path.join(dir, 'compose.yaml'), compose);
  fs.writeFileSync(path.join(dir, 'api.env'), 'FROM_API=1\nDATABASE_URL=postgres://wrong\nWS_DB_HOST=wrong\n');
  fs.writeFileSync(path.join(dir, 'migrate.env'), 'DATABASE_URL=postgres://canary-2266\n');
  fs.writeFileSync(path.join(dir, 'smoke.env'), 'FROM_SMOKE=1\n');
  fs.writeFileSync(path.join(dir, 'worker.env'), 'WS_ERASURE_ADMIN_URL=postgres://worker-only\n');
  const image = `example.invalid/api@sha256:${'0a'.repeat(32)}`;
  const env = { PATH: process.env.PATH, HOME: dir, WS_API_IMAGE: image, WS_API_IMAGE_A: image, WS_API_IMAGE_B: image, WS_RELEASE_IMAGE: image };
  const r = spawnSync('docker', ['compose', '--project-directory', dir, '-f', path.join(dir, 'compose.yaml'), '--profile', 'release', 'config', '--format', 'json'], { env, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true });
  assert.equal(r.status, 0, r.stderr);
  const all = JSON.parse(r.stdout).services;
  const { environment } = all.erasure;
  assert.equal(environment.DATABASE_URL, 'postgres://canary-2266', 'migrate.env wins over api.env');
  assert.equal(environment.FROM_API, '1');
  assert.equal(environment.WS_DB_HOST, '10.213.0.1');
  assert.equal(environment.WS_ERASURE_ADMIN_URL, undefined);
  for (const name of ['api-a', 'api-b', 'worker', 'scheduler'])
    assert.ok(!JSON.stringify(all[name]).includes('canary-2266'), `${name} must not get the migration role's file`);
});

test('#2266, ADR-0013: nothing but the owner’s hand runs it: no delivery step, sudoers rule, unit, script of the server or workflow names the service', () => {
  const server = path.join(REPO_ROOT, 'infra/server');
  const files = fs.readdirSync(server, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name !== 'compose.app.yaml')
    .map((f) => path.join(f.parentPath, f.name));
  const workflows = path.join(REPO_ROOT, '.github/workflows');
  files.push(...fs.readdirSync(workflows).map((f) => path.join(workflows, f)));
  for (const file of files)
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /scripts\/erasure\.ts|\bcompose\b[^\n]*\s(run|up)\s[^\n]*\serasure\b|\berasure (reapply|status|run|request)\b/, file);
});
