#!/usr/bin/env node
// Створено: 2026-12-12
// PRC-02, owner decision 2026-12-12 («роби всі автоматизації»). README.md.
//   node tools/housekeeping/index.mjs --reminder            exit 1 when the last report in #480 is older than 8 days
//   node tools/housekeeping/index.mjs --branches [--list]   print stale remote branches (default), never deletes
//   node tools/housekeeping/index.mjs --branches --delete   delete them (needs contents: write; re-checks each branch)
// GitHub is read with `gh api` REST only (GITHUB_TOKEN → GH_TOKEN). Fail closed on every API error.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  lastReportAt, reminderStatus, classifyBranch, openPrBranches, mergedPrAtHead, renderList,
} from './lib.mjs';

const args = process.argv.slice(2);
const env = { ...process.env, GH_TOKEN: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN };
const gh = (a) => execFileSync('gh', ['api', ...a], { encoding: 'utf8', env, maxBuffer: 1 << 26 });
const ghAll = (p) => JSON.parse(gh(['--paginate', '--slurp', p])).flat();
const ghJson = (p) => JSON.parse(gh([p]));
const summary = (text) => {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
};
const repo = process.env.GITHUB_REPOSITORY ?? ghJson('repos/{owner}/{repo}').full_name;
const R = `repos/${repo}`;

function reminder() {
  const r = reminderStatus(lastReportAt(ghAll(`${R}/issues/480/comments?per_page=100`)), Date.now());
  if (r.ok) console.log(r.message);
  else console.log(`::error title=Weekly external review overdue::${r.message}`);
  process.exitCode = r.ok ? 0 : 1;
}

function facts(b, openSet) {
  const f = { name: b.name, sha: b.commit.sha, protected: b.protected === true ? true : b.protected === false ? false : undefined,
    hasOpenPr: openSet.has(b.name), aheadBy: null, mergedPrSameHead: false, committedAt: null };
  return f;
}

// Enrich a branch that passed the cheap checks; any API error leaves the field unknown → kept.
function enrich(f, base) {
  try {
    const c = ghJson(`${R}/compare/${encodeURIComponent(base)}...${encodeURIComponent(f.sha)}?per_page=1`);
    f.aheadBy = Number.isInteger(c.ahead_by) ? c.ahead_by : null;
    f.committedAt = ghJson(`${R}/commits/${f.sha}`).commit?.committer?.date ?? null;
    if (f.aheadBy !== 0) {
      const owner = repo.split('/')[0];
      f.mergedPrSameHead = mergedPrAtHead(ghJson(`${R}/pulls?head=${encodeURIComponent(`${owner}:${f.name}`)}&state=closed&per_page=100`), f.sha, base);
    }
  } catch { f.aheadBy = null; f.committedAt = null; }
  return f;
}

function staleList(base, openSet, now) {
  const rows = [];
  for (const b of ghAll(`${R}/branches?per_page=100`)) {
    const f = facts(b, openSet);
    if (!classifyBranch({ ...f, committedAt: new Date(now).toISOString(), aheadBy: 0 }, base, now, 0).stale) continue; // cheap gate: name, protected, open PR
    const c = classifyBranch(enrich(f, base), base, now);
    if (c.stale) rows.push({ name: f.name, sha: f.sha, reason: c.reason });
  }
  return rows;
}

function branches() {
  const del = args.includes('--delete');
  if (del && args.includes('--list')) throw new Error('--list and --delete are exclusive');
  const base = ghJson(R).default_branch;
  const now = Date.now();
  const rows = staleList(base, openPrBranches(ghAll(`${R}/pulls?state=open&per_page=100`), repo), now);
  const deleted = []; const failed = [];
  if (del) {
    for (const r of rows) {
      // Re-check right before deleting: the branch still points at the same commit, is not protected and no open PR uses it
      // as head or base.
      try {
        const cur = ghJson(`${R}/branches/${encodeURIComponent(r.name)}`);
        const open = openPrBranches([
          ...ghAll(`${R}/pulls?state=open&head=${encodeURIComponent(`${repo.split('/')[0]}:${r.name}`)}&per_page=100`),
          ...ghAll(`${R}/pulls?state=open&base=${encodeURIComponent(r.name)}&per_page=100`),
        ], repo);
        if (cur.commit.sha !== r.sha || cur.protected !== false || open.has(r.name)) throw new Error('changed');
        gh(['-X', 'DELETE', `${R}/git/refs/heads/${r.name.split('/').map(encodeURIComponent).join('/')}`]);
        deleted.push(r.name);
      } catch { failed.push(r.name); }
    }
  }
  summary(renderList(rows, { deleted, failed, mode: del ? 'delete' : 'list' }));
  if (failed.length) process.exitCode = 1;
}

try {
  if (args.includes('--reminder')) reminder();
  else if (args.includes('--branches')) branches();
  else { console.error('usage: index.mjs --reminder | --branches [--list|--delete]'); process.exitCode = 2; }
} catch (e) {
  console.log(`::error title=housekeeping failed::${String(e.message).split('\n')[0]}`);
  process.exitCode = 1;
}
