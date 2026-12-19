#!/usr/bin/env node
// Створено: 2026-12-19
// node tools/release-build/index.mjs verify|captcha-key|image-ref|approve   (release cloud C5b, C5c; README.md)
// verify: HEAD is on origin/main, the workflow ran on main, the merged PR's required jobs are green; prints `tag=<7>`
//   and `sha=<40>` (appends them to $GITHUB_OUTPUT when set). captcha-key: VITE_CAPTCHA_SITE_KEY is set and well-formed
//   (the web job, before the install). image-ref: prints the registry reference of the API image
//   from REGISTRY_HOST, REGISTRY_PATH and TAG. approve: after verify, the run is the owner's manual start, CONFIRM is
//   the first 7 characters of the commit and DIGEST a sha256 digest; writes the approval record (C5c part 2). Reads GitHub only through `gh api` with the run's own token; writes nothing else.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { approvalRecord, checkCaptchaKey, checkConfirm, checkDigest, checkFromMain, checkGreen, checkInitiator, imageRef, mergedPrOf, tagOf } from './lib.mjs';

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
  const pr = mergedPrOf(api(`repos/${repo}/commits/${sha}/pulls`), sha);
  if (!pr) throw new Error('no merged pull request found for this commit: nothing proves its CI was green');
  const runs = api(`repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`).check_runs;
  const verdict = checkGreen(runs);
  if (!verdict.ok) throw new Error(`CI of PR #${pr.number} is not green: ${verdict.problems.join('; ')}`);
  return { sha, tag };
}

/** CICD-05 FR1, FR6: who started the run, the typed confirmation and the digest; the record goes to the summary and a file. */
function approve(env = process.env) {
  const sha = run('git', ['rev-parse', '--verify', 'HEAD^{commit}']);
  for (const verdict of [
    checkInitiator({ event: env.GITHUB_EVENT_NAME, actor: env.GITHUB_ACTOR, triggeringActor: env.GITHUB_TRIGGERING_ACTOR, owner: env.GITHUB_REPOSITORY_OWNER }),
    checkConfirm({ typed: env.CONFIRM, sha }),
    checkDigest(env.DIGEST),
  ]) {
    if (!verdict.ok) throw new Error(verdict.reason);
  }
  const runUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`;
  return approvalRecord({ owner: env.GITHUB_ACTOR, sha, digest: env.DIGEST, runUrl, at: new Date() });
}

function main() {
  const cmd = process.argv[2];
  if (cmd === 'verify') {
    const { sha, tag } = verify();
    const out = `sha=${sha}\ntag=${tag}\n`;
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, out);
    process.stdout.write(out);
  } else if (cmd === 'captcha-key') {
    checkCaptchaKey(process.env.VITE_CAPTCHA_SITE_KEY);
    console.log('VITE_CAPTCHA_SITE_KEY is set and well-formed');
  } else if (cmd === 'image-ref') {
    const e = process.env;
    console.log(imageRef({ host: e.REGISTRY_HOST, path: e.REGISTRY_PATH, name: 'api', tag: e.TAG }));
  } else if (cmd === 'approve') {
    const { record, markdown } = approve();
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
    fs.writeFileSync(process.argv[3] ?? 'release-approval.json', `${JSON.stringify(record, null, 2)}\n`);
    process.stdout.write(markdown);
  } else {
    console.error('usage: index.mjs verify|captcha-key|image-ref|approve [file]');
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
