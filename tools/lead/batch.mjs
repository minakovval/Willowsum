// usage: node tools/lead/batch.mjs [--dry-run] N N [N…] — group merge (merge checklist «Batch merge»; owner, 2026-12-20).
// Admits PRs whose only merge-ready failures are `sync:` lines and whose files are disjoint (at most 5), checks them
// together in one test PR on `mq/batch-<stamp>` built in $LEAD_WT from main, merges each on its exact head when that CI
// is green, splits a red group in halves to find the PR that breaks it. Env: CLAUDE_SESSION_URL (required),
// CLAUDE_MODEL_FAMILY (default Opus), GH_REPO, LEAD_WT (as env.sh). Needs `gh` logged in; run it as a background command.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { batchMerge } from './lib/batch.mjs';

const lib = await import(fileURLToPath(new URL('../pr-rules/lib/merge-ready.mjs', import.meta.url)));
const args = process.argv.slice(2);
const dryRun = args[0] === '--dry-run';
const nums = dryRun ? args.slice(1) : args;
const bad = nums.find((n) => !/^[1-9][0-9]*$/.test(n));
if (bad !== undefined || nums.length < 2) {
  console.error(bad !== undefined ? `not a PR number: ${bad}` : 'usage: node tools/lead/batch.mjs [--dry-run] N N [N…]');
  process.exit(2);
}
const session = process.env.CLAUDE_SESSION_URL ?? '';
if (!/^https:\/\/claude\.ai\/code\/session_[A-Za-z0-9]+$/.test(session)) {
  console.error('CLAUDE_SESSION_URL must be https://claude.ai/code/session_<id>: the Claude-Session trailer of the merge commits');
  process.exit(2);
}
const family = process.env.CLAUDE_MODEL_FAMILY || 'Opus';
if (!/^[A-Za-z]+$/.test(family)) {
  console.error('CLAUDE_MODEL_FAMILY must be letters only (Opus, Sonnet, Haiku)');
  process.exit(2);
}
process.env.GH_REPO ||= 'minakovval/Willowsum';
const wt = process.env.LEAD_WT || path.join(process.env.TMPDIR || tmpdir(), 'willowsum-lead-wt');
if (!existsSync(wt)) {
  console.error(`LEAD_WT=${wt} is not a directory: git worktree add --detach "$LEAD_WT" origin/main`);
  process.exit(1);
}
const git = (a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const code = await batchMerge(nums, {
  gh: lib.ghApi, git, evaluate: lib.evaluate, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  out: (s) => console.log(s), log: (s) => console.error(s), session, family, dryRun,
});
process.exit(code);
