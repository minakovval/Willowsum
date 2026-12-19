# tools/lead — merge scripts of the coordinator

**Створено:** 2026-12-19 · **Оновлено:** 2026-12-19

Bash and Node helpers that merge PRs for whoever coordinates the pipeline (the lead, then the project's coordinator;
[roles](../../.claude/skills/pr-pipeline/references/project-roles.md)). They sit behind
[`pr-pipeline`](../../.claude/skills/pr-pipeline/SKILL.md) §1 step 6 and the [merge checklist](../../.claude/skills/pr-pipeline/references/merge-checklist.md);
the rules are those of `tools/pr-rules/merge-ready.mjs`, the scripts only wait, re-run, confirm a sync and merge.
Requires `gh` (REST only) and `node`.

| Script | Args | What it does |
| --- | --- | --- |
| `mq.sh` | `N [N…]` | merges the PRs one by one with `mg.sh`; prints one line per PR; log in `$LEAD_LOG_DIR/mg-N.log` |
| `mg.sh` | `N` | merged → stop; not behind `main` (or merge-ready says «no sync needed») → `go2.sh`; else `syncgo.sh` |
| `go2.sh` | `N SHA` | waits for the checks of the head, marks ready, re-runs failed or cancelled merge-gate runs one at a time, then `ml.sh` |
| `syncgo.sh` | `N` | `update-branch` of the PR, waits for the new head, `sconf.sh`, then `go2.sh` |
| `sconf.sh` | `N OLD NEW [sec]` | checks that the PR's changed lines equal those of the old head, then posts `Verdict: Ready` (and `Security verdict: Ready` with `sec`) on the new head |
| `ml.sh` | `N` | waits for the latest run of every check to be green, runs `merge-ready.mjs` (and `ci-sup.mjs` for the «superseded» rule), squash-merges on the exact head with three tries |
| `ci-sup.mjs` | `N [N…]` | prints `N OK …` or `N NO …`: CI of the head under `acceptCancelled` and `acceptSuperseded` |
| `env.sh` | — | sourced by the others: the variables below |

| Variable | Default | Meaning |
| --- | --- | --- |
| `GH_REPO` | `minakovval/Willowsum` | `owner/repo` for every API call |
| `LEAD_WT` | `${TMPDIR:-/tmp}/willowsum-lead-wt` | worktree used by merge-ready and sync confirmation: `git worktree add --detach "$LEAD_WT" origin/main` |
| `LEAD_LOG_DIR` | `${TMPDIR:-/tmp}/willowsum-lead-logs` | logs of `mq.sh` |
| `CLAUDE_SESSION_URL` | none, required by `ml.sh` | the `Claude-Session:` trailer of the merge commit (the coordinating session's URL); `ml.sh` stops with a message when it is unset |
| `CLAUDE_MODEL_FAMILY` | `Opus` | the `Co-Authored-By: Claude <family>` trailer of the merge commit (no version digits) |
| `SC` | empty | set to `1` after a sync confirmation: `ml.sh` also waits for `merge-gate` and runs `merge-ready --sync-confirm` |

The repository root is taken from the script's location; no path is fixed. Test: `node --test 'tools/lead/**/*.test.mjs'`
(syntax of every script, no absolute `/tmp/` or `/home/` path, the session-trailer guard).
