#!/usr/bin/env node
// Created: 2026-12-10
// The reviewer brief of the pr-cycle workflow (weekly review 57, proposal 26):
// `node tools/pr-cycle/review-brief.mjs <PR>` prints PR number, head SHA, tier, the diff file list and the
// requirement files named in the PR body. REST only, through `gh api`. Exit 0 printed; 1 failed; 2 usage.
import { execFileSync } from 'node:child_process';

// File names and the PR body are written by the PR's author: no control characters (a newline would forge a line of the brief).
export const clean = (t) => String(t).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '?');

const REPO = 'minakovval/Willowsum';
const REQ_RE = /docs\/requirements\/[\w./-]*?\.md/g;

/** Requirement files named in a PR body, unique, in order of appearance. */
export function requirementFiles(body) {
  return [...new Set(String(body ?? '').match(REQ_RE) ?? [])].filter((p) => !p.split('/').includes('..'));
}

/** `sensitive` when the PR has the label (security-review is then required), else `standard`. */
export function tier(labels) {
  return (labels ?? []).some((l) => (typeof l === 'string' ? l : l?.name) === 'sensitive') ? 'sensitive' : 'standard';
}

/** The brief text from the PR object (`pulls/N`) and its file list (`pulls/N/files`). */
export function buildBrief(pr, files) {
  const lines = [
    `PR: #${pr.number}`,
    `Head: ${pr.head.sha}`,
    `Tier: ${tier(pr.labels)}`,
    `Files (${files.length}):`,
    ...files.map((f) => `- ${clean(f.filename)}${f.status && f.status !== 'modified' ? ` (${f.status})` : ''}`),
    'Requirement files:',
    ...(requirementFiles(pr.body).map((r) => `- ${r}`)),
  ];
  if (!requirementFiles(pr.body).length) lines.push('- none named in the PR body');
  lines.push('Review body must contain the line `Model: <model>`.');
  return lines.join('\n');
}

function gh(path) {
  return JSON.parse(execFileSync('gh', ['api', '--paginate', '--slurp', path], { encoding: 'utf8', maxBuffer: 64 << 20 }));
}

export function main(argv) {
  const n = Number(argv[0]);
  if (!Number.isInteger(n) || n <= 0) { console.error('usage: node tools/pr-cycle/review-brief.mjs <PR>'); return 2; }
  try {
    const pr = gh(`repos/${REPO}/pulls/${n}`).flat()[0];
    const files = gh(`repos/${REPO}/pulls/${n}/files?per_page=100`).flat();
    console.log(buildBrief(pr, files));
    return 0;
  } catch (e) {
    console.error(`review-brief failed: ${e.message}`);
    return 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = main(process.argv.slice(2));
