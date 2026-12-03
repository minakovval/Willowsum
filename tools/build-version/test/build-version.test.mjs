// Створено: 2026-12-03
// The build's version (owner, 2026-12-03, planning hand-off §7 item 3): `git describe --tags --match 'wave-*'` and the
// commit, computed by the build (CI) and passed as WS_VERSION / WS_COMMIT; the apps only read them. Synthetic values and
// a throwaway local git repository; no network.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildVersion, githubEnvLines } from '../lib.mjs';
import { buildVersionFromGit } from '../index.mjs';
import * as apiBuildInfo from '../../../apps/api/src/platform/config/build-info.ts';
import { webBuildInfo } from '../../../apps/web/build-info.ts';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const CLI = fileURLToPath(new URL('../index.mjs', import.meta.url));

test('buildVersion: the nearest wave tag as git describe prints it, and the full commit', () => {
  assert.deepEqual(buildVersion({ describe: 'wave-3', commit: COMMIT, packageVersion: '0.0.0' }), {
    version: 'wave-3',
    commit: COMMIT,
  });
  assert.deepEqual(buildVersion({ describe: 'wave-12-5-g0123456789ab', commit: COMMIT, packageVersion: '0.0.0' }), {
    version: 'wave-12-5-g0123456789ab',
    commit: COMMIT,
  });
});

test('buildVersion: no wave tag yet — the root package.json version and the short commit, `0.0.0-g<12 hex>`', () => {
  assert.deepEqual(buildVersion({ describe: null, commit: COMMIT, packageVersion: '0.0.0' }), {
    version: '0.0.0-g0123456789ab',
    commit: COMMIT,
  });
});

test('buildVersion: anything else fails the build, never falls back (a malformed or hostile tag, a poc-* tag)', () => {
  for (const describe of [
    'poc-0.2',
    'wave-x',
    'wave-',
    'wave-3-5-gXYZ',
    'wave-3\nWS_COMMIT=evil',
    'wave-3; rm -rf /',
    'wave-3$(id)',
    `wave-${'1'.repeat(70)}`,
    '',
  ]) {
    assert.throws(() => buildVersion({ describe, commit: COMMIT, packageVersion: '0.0.0' }), /wave tag/, describe);
  }
  for (const commit of ['HEAD', '0123abc', COMMIT.toUpperCase(), `${COMMIT}\nX=1`, '']) {
    assert.throws(() => buildVersion({ describe: 'wave-3', commit, packageVersion: '0.0.0' }), /commit/, commit);
  }
  for (const packageVersion of ['', 'latest', '1.0', '0.0.0\nX=1', undefined]) {
    assert.throws(() => buildVersion({ describe: null, commit: COMMIT, packageVersion }), /package\.json/);
  }
});

test('githubEnvLines: exactly two KEY=value lines for $GITHUB_ENV', () => {
  assert.equal(
    githubEnvLines({ version: 'wave-3-5-g0123456789ab', commit: COMMIT }),
    `WS_VERSION=wave-3-5-g0123456789ab\nWS_COMMIT=${COMMIT}\n`,
  );
});

test('every value the build produces is accepted by the API and the web build (the apps only read it)', () => {
  for (const describe of ['wave-1', 'wave-9999-123456-g0123456789ab', null]) {
    const { version, commit } = buildVersion({ describe, commit: COMMIT, packageVersion: '0.0.0' });
    assert.match(version, apiBuildInfo.VERSION_PATTERN);
    assert.match(commit, apiBuildInfo.COMMIT_PATTERN);
    assert.deepEqual(webBuildInfo({ WS_VERSION: version, WS_COMMIT: commit }), { version, commit });
  }
  assert.doesNotMatch('poc-0.2', apiBuildInfo.VERSION_PATTERN, 'there are no poc-* tags (owner, 2026-12-03)');
  assert.throws(() => webBuildInfo({ WS_VERSION: 'poc-0.2' }), /WS_VERSION/);
});

function repo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-version-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'test');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'tag.gpgsign', 'false');
    const commit = (subject) => git('commit', '-q', '--allow-empty', '-m', subject);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '0.0.0' }));
    return fn({ dir, git, commit });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('buildVersionFromGit: no wave tag, at a wave tag, after it; poc-* and other tags are ignored', () => {
  repo(({ dir, git, commit }) => {
    commit('PRC-01: start (#1)');
    git('tag', 'v1');
    let head = git('rev-parse', 'HEAD');
    assert.deepEqual(buildVersionFromGit(dir), { version: `0.0.0-g${head.slice(0, 12)}`, commit: head });

    git('tag', 'wave-2');
    assert.deepEqual(buildVersionFromGit(dir), { version: 'wave-2', commit: head });

    commit('FIN-03: list (#2)');
    git('tag', 'poc-0.3');
    commit('FIN-01: accounts (#3)');
    head = git('rev-parse', 'HEAD');
    assert.deepEqual(buildVersionFromGit(dir), { version: `wave-2-2-g${head.slice(0, 12)}`, commit: head });

    git('tag', '-a', 'wave-3', '-m', 'wave 3');
    assert.equal(buildVersionFromGit(dir).version, 'wave-3');
  });
});

test('buildVersionFromGit: a malformed nearest wave-* tag fails the build', () => {
  repo(({ dir, git, commit }) => {
    commit('PRC-01: start (#1)');
    git('tag', 'wave-1');
    commit('FIN-03: list (#2)');
    git('tag', 'wave-$(id)');
    assert.throws(() => buildVersionFromGit(dir), /wave tag/);
  });
});

test('buildVersionFromGit: a shallow clone fails the build instead of a silent fallback (needs fetch-depth: 0)', () => {
  repo(({ dir, git, commit }) => {
    commit('PRC-01: start (#1)');
    git('tag', 'wave-1');
    commit('FIN-03: list (#2)');
    const shallow = `${dir}-shallow`;
    try {
      execFileSync('git', ['clone', '-q', '--depth', '1', `file://${dir}`, shallow]);
      assert.throws(() => buildVersionFromGit(shallow), /fetch-depth: 0/);
    } finally {
      fs.rmSync(shallow, { recursive: true, force: true });
    }
  });
});

test('CLI: prints the two lines; --github-env appends them to $GITHUB_ENV; WS_VERSION in the environment is ignored', () => {
  repo(({ dir, git, commit }) => {
    commit('PRC-01: start (#1)');
    git('tag', 'wave-1');
    const head = git('rev-parse', 'HEAD');
    const env = { ...process.env, WS_VERSION: 'evil', WS_COMMIT: 'evil' };
    delete env.GITHUB_ENV;
    const run = (args, extra = {}) =>
      spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' });

    const printed = run([]);
    assert.equal(printed.status, 0, printed.stderr);
    assert.equal(printed.stdout, `WS_VERSION=wave-1\nWS_COMMIT=${head}\n`);

    const file = path.join(dir, 'github-env');
    fs.writeFileSync(file, 'EARLIER=1\n');
    const appended = run(['--github-env'], { GITHUB_ENV: file });
    assert.equal(appended.status, 0, appended.stderr);
    assert.equal(fs.readFileSync(file, 'utf8'), `EARLIER=1\nWS_VERSION=wave-1\nWS_COMMIT=${head}\n`);

    const noFile = run(['--github-env']);
    assert.equal(noFile.status, 1);
    assert.match(noFile.stderr, /GITHUB_ENV/);
  });
});
