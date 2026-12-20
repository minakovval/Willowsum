#!/usr/bin/env node
// Створено: 2026-12-03 · Оновлено: 2026-12-04
// The lead's merge of one PR (merge checklist step 6; process review 56, proposals 5 and 7):
// `node tools/pr-rules/automerge.mjs <PR> [--worktree <path>] [--sync-confirm]`.
// Marks a draft PR ready for review, waits for CI on the current head (every 60 s, at most 90 min), optionally posts
// the lead's sync confirmation (`--sync-confirm`), runs the merge-ready checks (a cancelled run of any job counts
// when a run of the same name and app succeeded on that head and started later), merges with squash on the exact head SHA and resets the main
// clone and the worktree to the new origin/main. Prints `MERGED …` and the open PR count of the working branches
// (`LEAD open PRs: N of 15`, then `LEAD open PRs by release: … M of 5`), or the failing checks and `NOT MERGED`.
// Exit 0: merged and reset; 1: not merged or a reset failed; 2: usage. Needs `gh` (REST only).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from './lib/automerge.mjs';

// АН-7 (A6): after a merge the facts of the PR are counted locally (read-only on GitHub, Q-088) from the repository root.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const facts = (n) => execFileSync('node', ['tools/token-report/index.mjs', 'gh-facts', '--prs', String(n)], { cwd: root, encoding: 'utf8', timeout: 180_000 });

process.exitCode = await main(process.argv.slice(2), { facts });
