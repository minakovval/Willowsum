#!/usr/bin/env node
// Створено: 2026-12-10
// `node tools/owner-answers/index.mjs [--check|--apply [--body-file <file>]] [--register <file>] [--log-dir <dir>]` — open owner answers (label
// `owner-answer`, or the owner's issues with the `<!-- owner-key: -->` marker, as the dashboard reads them) not yet in
// docs/plans/owner-questions-later.md: proposed register edits, the rest listed. Exit 1 when one is older than 24 h.
// Reads GitHub with `gh api` REST only (GITHUB_TOKEN → GH_TOKEN in CI). README.md.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ownerIssues, parseRegister, classify, render, applyEdits, prBody, MARKER } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const env = { ...process.env, GH_TOKEN: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN };
const ghAll = (p) => JSON.parse(execFileSync('gh', ['api', '--paginate', '--slurp', p], { encoding: 'utf8', env, maxBuffer: 1 << 26 })).flat();
const repo = process.env.GITHUB_REPOSITORY ?? JSON.parse(execFileSync('gh', ['api', 'repos/{owner}/{repo}'], { encoding: 'utf8', env })).full_name;

const since = new Date(Date.now() - 60 * 864e5).toISOString();
const issues = ownerIssues(
  ghAll('repos/{owner}/{repo}/issues?labels=owner-answer&state=open&per_page=100'),
  ghAll(`repos/{owner}/{repo}/issues?creator={owner}&state=open&since=${since}&per_page=100`), MARKER);
const regFile = opt('--register', 'docs/plans/owner-questions-later.md');
const regText = fs.readFileSync(regFile, 'utf8');
const reg = parseRegister(regText);
const dir = opt('--log-dir', 'docs/decisions/log');
const logText = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
const c = classify(issues, reg, logText, Date.now());
if (args.includes('--apply')) {
  // writes only the simple picks into the register (and the PR body to --body-file); issues are never changed or closed
  const a = applyEdits(regText, c.propose);
  if (a.applied.length) fs.writeFileSync(regFile, a.text);
  if (opt('--body-file') && a.applied.length) fs.writeFileSync(opt('--body-file'), prBody(a.applied, repo, new Date().toISOString().slice(0, 10)));
  console.log(`applied ${a.applied.length}: ${a.applied.map((r) => r.key).join(', ') || '-'}; skipped ${a.skipped.length}: ${a.skipped.map((r) => `${r.key} (${r.why})`).join(', ') || '-'}`);
} else {
  const r = render(c, repo, { check: args.includes('--check') });
  console.log(r.text);
  process.exitCode = r.code;
}
