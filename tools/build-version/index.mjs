#!/usr/bin/env node
// Створено: 2026-12-03
// node tools/build-version/index.mjs [--github-env]
// The build's WS_VERSION and WS_COMMIT from the local git history (README.md): prints them, or with --github-env appends
// them to the file $GITHUB_ENV names (a CI step before the web build and the API image). Git runs without a shell;
// the values are checked before they are written. No network.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ABBREV, buildVersion, githubEnvLines } from './lib.mjs';

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** `{ version, commit }` of HEAD in the repository at `cwd` (its root package.json gives the fallback version). */
export function buildVersionFromGit(cwd = process.cwd()) {
  if (git(['rev-parse', '--is-shallow-repository'], cwd) !== 'false')
    throw new Error('a shallow clone has no wave tags to describe: check out with fetch-depth: 0');
  const commit = git(['rev-parse', '--verify', 'HEAD^{commit}'], cwd);
  const root = git(['rev-parse', '--show-toplevel'], cwd);
  let describe = null;
  // Exit 0 when a matching tag is reachable; 128 when none is ("No names found" / "cannot describe").
  try {
    describe = git(['describe', '--tags', '--match', 'wave-*', `--abbrev=${ABBREV}`, 'HEAD'], cwd);
  } catch (e) {
    if (e.status !== 128) throw e;
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  return buildVersion({ describe, commit, packageVersion: pkg.version });
}

function main() {
  const lines = githubEnvLines(buildVersionFromGit());
  if (process.argv.includes('--github-env')) {
    const file = process.env.GITHUB_ENV;
    if (!file) throw new Error('--github-env: GITHUB_ENV is not set (run it in a GitHub Actions step)');
    fs.appendFileSync(file, lines);
  }
  process.stdout.write(lines);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (e) {
    process.stderr.write(`build-version: ${e.message}\n`);
    process.exit(1);
  }
}
