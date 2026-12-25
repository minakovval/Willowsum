#!/usr/bin/env node
// Створено: 2026-12-19
// node tools/release-build/index.mjs verify|captcha-key|web-site|image-ref|approve|journal   (release cloud C5b, C5c, C5e; README.md)
// verify: HEAD is on origin/main, the workflow ran on main, the merged PR's required jobs are green; prints `tag=<7>`
//   and `sha=<40>` (appends them to $GITHUB_OUTPUT when set). captcha-key: VITE_CAPTCHA_SITE_KEY is set and well-formed
//   (the web job, before the install). web-site <dir>: the downloaded web build is the build of HEAD. image-ref: prints the registry reference of the API image
//   from REGISTRY_HOST, REGISTRY_PATH and TAG. approve: after verify, the run is the owner's manual start, CONFIRM is
//   the first 7 characters of the commit and DIGEST a sha256 digest; writes the approval record (C5c part 2). With
//   ACTION=rollback (C5e part 2), CONFIRM names the commit of main to go back to and DIGEST is empty. journal: the
//   release journal record of the run (journal.mjs; C5e part 2). Reads GitHub only through `gh api` with the run's own
//   token; writes nothing else but the journal record.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { changesOf, journalEntry, parseServerLine, writeJournal } from './journal.mjs';
import { ACTIONS, approvalRecord, checkCaptchaKey, checkConfirm, checkDigest, checkFromMain, checkGreen, checkInitiator, checkRollbackTarget, checkWebSite, imageRef, mergedPrOf, tagOf, TAG } from './lib.mjs';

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

/** The downloaded web build at `dir` is the build of HEAD (release cloud C5); throws otherwise. */
export function webSite(dir, sha = run('git', ['rev-parse', '--verify', 'HEAD^{commit}'])) {
  if (!dir || !fs.existsSync(dir)) throw new Error('the web build is missing');
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => [path.relative(dir, path.join(e.parentPath, e.name)), e.isFile()]);
  const version = path.join(dir, 'version.json');
  const verdict = checkWebSite({ files, version: files.some(([n, plain]) => n === 'version.json' && plain) ? fs.readFileSync(version, 'utf8') : '', sha });
  if (!verdict.ok) throw new Error(verdict.reason);
}

/** Is the commit on origin/main? (exit 1 of merge-base --is-ancestor is «no», anything else an error) */
function onMain(sha) {
  try {
    run('git', ['merge-base', '--is-ancestor', sha, 'origin/main']);
    return true;
  } catch (e) {
    if (e.status !== 1) throw e;
    return false;
  }
}

/** The full commit of 7 typed hex characters, or '' when git finds none or more than one. */
function resolveTag(typed) {
  if (!TAG.test(typed ?? '')) return '';
  try {
    return run('git', ['rev-parse', '--verify', '--quiet', `${typed}^{commit}`]);
  } catch {
    return '';
  }
}

/**
 * CICD-05 FR1, FR5, FR6: who started the run, the action, the typed confirmation and the digest; the record goes to
 * the summary and a file. A release confirms HEAD; a rollback names the commit of main to go back to, without a digest.
 */
function approve(env = process.env) {
  const action = env.ACTION || 'release';
  if (!ACTIONS.includes(action)) throw new Error('ACTION is neither release nor rollback');
  let sha = run('git', ['rev-parse', '--verify', 'HEAD^{commit}']);
  const checks = [checkInitiator({ event: env.GITHUB_EVENT_NAME, actor: env.GITHUB_ACTOR, triggeringActor: env.GITHUB_TRIGGERING_ACTOR, owner: env.GITHUB_REPOSITORY_OWNER })];
  if (action === 'release') checks.push(checkConfirm({ typed: env.CONFIRM, sha }), checkDigest(env.DIGEST));
  else {
    const resolved = resolveTag(env.CONFIRM);
    checks.push(checkRollbackTarget({ typed: env.CONFIRM, resolved, onMain: resolved !== '' && onMain(resolved), digest: env.DIGEST ?? '' }));
    sha = resolved;
  }
  for (const verdict of checks) if (!verdict.ok) throw new Error(verdict.reason);
  const runUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`;
  return approvalRecord({ owner: env.GITHUB_ACTOR, sha, digest: action === 'release' ? env.DIGEST : null, runUrl, at: new Date(), action });
}

/** A requirement source of this ID exists (docs/requirements/<module>/<ID>.md). */
function knownRequirement(id) {
  const dir = `docs/requirements/${id.split('-')[0].toLowerCase()}`;
  return fs.existsSync(path.join(dir, `${id}.md`));
}

/**
 * CICD-05 FR6, CICD-08 FR4 (C5e part 2): the journal record of this run, from the approval job's outputs, the server
 * journal line the deploy job handed on and the deploy job's result; the PRs and IDs from the subjects of main between
 * the previous live release and this one. Written to the run summary first, then to the journal place.
 */
function journal(env = process.env) {
  const approval = {
    action: env.ACTION, approvedBy: env.APPROVED_BY, at: env.APPROVED_AT, commit: env.COMMIT, tag: env.TAG, digest: env.DIGEST || null,
    run: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`,
  };
  if (!ACTIONS.includes(approval.action) || !TAG.test(approval.tag ?? '') || tagOf(approval.commit) !== approval.tag
    || !/^[A-Za-z0-9-]{1,39}$/.test(approval.approvedBy ?? '') || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(approval.at ?? '')
    || (approval.digest !== null && !/^sha256:[0-9a-f]{64}$/.test(approval.digest)))
    throw new Error('the approval outputs are malformed');
  const server = parseServerLine(env.SERVER_LINE);
  let changes = null;
  const prev = server?.previous ? resolveTag(server.previous) : '';
  if (prev) {
    const range = approval.action === 'rollback' ? `${approval.commit}..${prev}` : `${prev}..${approval.commit}`;
    changes = changesOf(run('git', ['log', '--format=%s', '--first-parent', range]), knownRequirement);
  }
  const entry = journalEntry({ approval, server, job: env.DEPLOY_RESULT, changes });
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, entry.markdown);
  process.stdout.write(entry.markdown);
  const api = (method, route, body) => JSON.parse(execFileSync('gh', ['api', '--method', method, route, '--input', '-'], { encoding: 'utf8', input: JSON.stringify(body), stdio: ['pipe', 'pipe', 'pipe'] }));
  const id = writeJournal(entry, { repo: env.GITHUB_REPOSITORY, api });
  console.log(`release journal: deployment ${id} (${entry.state})`);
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
  } else if (cmd === 'web-site') {
    webSite(process.argv[3]);
    console.log('the web app is the build of this commit');
  } else if (cmd === 'image-ref') {
    const e = process.env;
    console.log(imageRef({ host: e.REGISTRY_HOST, path: e.REGISTRY_PATH, name: 'api', tag: e.TAG }));
  } else if (cmd === 'approve') {
    const { record, markdown } = approve();
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
    fs.writeFileSync(process.argv[3] ?? 'release-approval.json', `${JSON.stringify(record, null, 2)}\n`);
    // Checked values only: they go to the deploy and journal jobs as job outputs.
    const out = `action=${record.action}\ntag=${record.tag}\ncommit=${record.commit}\napproved_by=${record.approvedBy}\napproved_at=${record.at}\n`;
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, out);
    process.stdout.write(markdown);
  } else if (cmd === 'journal') {
    journal();
  } else {
    console.error('usage: index.mjs verify|captcha-key|web-site <dir>|image-ref|approve [file]|journal');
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
