#!/usr/bin/env node
// Створено: 2026-12-19
// node tools/release-build/index.mjs verify|image-ref   (release cloud C5b; README.md)
// verify: HEAD is on origin/main, the workflow ran on main, the merged PR's required jobs are green; prints `tag=<7>`
//   and `sha=<40>` (appends them to $GITHUB_OUTPUT when set). image-ref: prints the registry reference of the API image
//   from REGISTRY_HOST, REGISTRY_PATH and TAG. Reads GitHub only through `gh api` with the run's own token; writes nothing else.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkFromMain, checkGreen, imageRef, tagOf } from './lib.mjs';

const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const api = (route) => JSON.parse(run('gh', ['api', route]));

function verify(env = process.env) {
  const sha = run('git', ['rev-parse', '--verify', 'HEAD^{commit}']);
  const tag = tagOf(sha);
  let ancestor = false;
  try {
    run('git', ['merge-base', '--is-ancestor', sha, 'origin/main']);
    ancestor = true;
  } catch (e) {
    if (e.status !== 1) throw e;
  }
  const main = checkFromMain({ ref: env.GITHUB_REF, ancestor });
  if (!main.ok) throw new Error(main.reason);
  const repo = env.GITHUB_REPOSITORY;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error('GITHUB_REPOSITORY is malformed');
  const prs = api(`repos/${repo}/commits/${sha}/pulls`);
  if (prs.length === 0 || !FULL(prs[0].head?.sha)) throw new Error('no merged pull request found for this commit: nothing proves its CI was green');
  const runs = api(`repos/${repo}/commits/${prs[0].head.sha}/check-runs?per_page=100`).check_runs;
  const verdict = checkGreen(runs);
  if (!verdict.ok) throw new Error(`CI of PR #${prs[0].number} is not green: ${verdict.problems.join('; ')}`);
  return { sha, tag };
}
const FULL = (s) => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);

function main() {
  const cmd = process.argv[2];
  if (cmd === 'verify') {
    const { sha, tag } = verify();
    const out = `sha=${sha}\ntag=${tag}\n`;
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, out);
    process.stdout.write(out);
  } else if (cmd === 'image-ref') {
    const e = process.env;
    console.log(imageRef({ host: e.REGISTRY_HOST, path: e.REGISTRY_PATH, name: 'api', tag: e.TAG }));
  } else {
    console.error('usage: index.mjs verify|image-ref');
    process.exit(2);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error(`::error::${String(e.message).replace(/[\r\n]+/g, ' ').slice(0, 300)}`);
    process.exit(1);
  }
}
