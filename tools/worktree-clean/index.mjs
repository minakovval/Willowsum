#!/usr/bin/env node
// Створено: 2026-12-10 · Оновлено: 2026-12-10
// The lead's worktree cleanup (pr-pipeline step 7; owner decision 2026-12-10, docs/decisions/log/2026-12-10-worktree-cleanup.md):
// `node tools/worktree-clean/index.mjs [--dry-run] [--remove --archive-dir <dir>]`.
// Default is the report (`--dry-run`): nothing is changed. `--remove` runs `git worktree remove <path>` (never forced)
// for worktrees whose HEAD commit belongs only to merged or closed PRs; a dirty one is archived into `--archive-dir`
// (diff vs HEAD + `git status --porcelain`) and left in place, listed for the lead. The main checkout, worktrees of open
// PRs, worktrees without a PR and locked ones are skipped. Needs `gh` (REST only) and `git`; run it inside the repository.
// Exit 0: done (also with kept or dirty worktrees); 1: a removal or the API failed; 2: usage.
import { main } from './lib/worktree-clean.mjs';

process.exitCode = await main(process.argv.slice(2));
