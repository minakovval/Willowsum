# tools/lead — merge scripts of the coordinator

**Створено:** 2026-12-19 · **Оновлено:** 2026-12-20

Bash and Node helpers that merge PRs for whoever coordinates the pipeline (the lead, then the project's coordinator;
[roles](../../.claude/skills/pr-pipeline/references/project-roles.md)). They sit behind
[`pr-pipeline`](../../.claude/skills/pr-pipeline/SKILL.md) §1 step 6 and the [merge checklist](../../.claude/skills/pr-pipeline/references/merge-checklist.md);
the rules are those of `tools/pr-rules/merge-ready.mjs`, the scripts only wait, re-run, confirm a sync and merge.
Requires `gh` (REST only) and `node`.

| Script | Args | What it does |
| --- | --- | --- |
| `mq.sh` | `N [N…]` | merges the PRs one by one with `mg.sh`; prints one line per PR; log in `$LEAD_LOG_DIR/mg-N.log`; then `state-merged.mjs` and `pr-tokens.sh` with the same numbers |
| `state-merged.mjs` | `N [N…]` | adds each merged PR (title, UTC time) under «## Злито» in #179, newest first, no duplicates; sets the title date to today; drops the oldest merged lines to stay within 5 000 characters; never fails `mq.sh` |
| `pr-tokens.sh` | `N [N…]` | `token-report batch` for the merged PRs with this session's agents (`WS_SUBAGENTS_DIR`, default the newest `~/.claude/projects/*/*/subagents`); runs `gh-facts` and posts the records as a comment «Облік токенів PR #N» with a jsonl block on each merged PR (never on #180) for the daily metrics PR; always exits 0 |
| `mg.sh` | `N` | merged → stop; not behind `main` (or merge-ready says «no sync needed») → `go2.sh`; else `syncgo.sh` |
| `go2.sh` | `N SHA` | waits for the checks of the head, marks ready, re-runs failed or cancelled merge-gate runs one at a time, then `ml.sh` |
| `syncgo.sh` | `N` | `update-branch` of the PR, waits for the new head, then `SC=1 go2.sh` (`ml.sh` runs `--sync-confirm` after CI) |
| `sconf.sh` | `N` | runs `merge-ready.mjs N --sync-confirm` (all conditions of «The lead confirms a sync itself»; posts nothing when one fails) |
| `ml.sh` | `N` | brings `$LEAD_WT` to `origin/main`, waits for the latest run of every check to be green, runs `merge-ready.mjs` (and `ci-sup.mjs` for the «superseded» rule); merges only on merge-ready's final `READY` (exit 0), or `NOT READY` (exit 1) accepted by the superseded or twin-cancelled rule; anything else stops; squash-merges on the exact head with three tries |
| `batch.mjs` | `[--dry-run] N N [N…]` | group merge ([merge checklist](../../.claude/skills/pr-pipeline/references/merge-checklist.md) «Batch merge»): admits PRs whose only merge-ready failures are `sync:` lines, files disjoint, at most 5; builds one test branch `mq/batch-<stamp>` from `main` in `$LEAD_WT` (a `--no-ff` merge of each head with the two trailers), opens a draft test PR, waits for its CI (the PR's own description, gate and label workflows do not count), closes and deletes it; green → squash-merges each PR on its exact head while `main` moved only by these merges; red → halves on the current `main` until the culprit is alone (`CULPRIT #N`: normal path); at most 6 test runs; any other failure stops the rest of the group; `main` is read again before every merge call and the new commit's parent is checked (moved by someone else → `STOP`). Prints each PR's `READ` lines at `GROUP`; `--dry-run` only prints the group. A failed cleanup prints `LEFT …`; a run killed while waiting leaves its test PR and branch: close them (`gh api repos/{owner}/{repo}/git/matching-refs/heads/mq/batch-`) |
| `ci-sup.mjs` | `N [N…]` | prints `N OK …` or `N NO …`: CI of the head under `acceptCancelled` and `acceptSuperseded` |
| `env.sh` | — | sourced by the others: the variables below; `need_pr` (every script refuses a PR number that is not digits only) |

| Variable | Default | Meaning |
| --- | --- | --- |
| `GH_REPO` | `minakovval/Willowsum` | `owner/repo` for every API call |
| `LEAD_WT` | `${TMPDIR:-/tmp}/willowsum-lead-wt` | worktree used by merge-ready and sync confirmation: `git worktree add --detach "$LEAD_WT" origin/main` |
| `LEAD_LOG_DIR` | `${TMPDIR:-/tmp}/willowsum-lead-logs` | logs of `mq.sh` |
| `CLAUDE_SESSION_URL` | none, required by `ml.sh` and `batch.mjs` | the `Claude-Session:` trailer of the merge commit (the coordinating session's URL); `ml.sh` stops with a message when it is unset or not `https://claude.ai/code/session_<id>` |
| `CLAUDE_MODEL_FAMILY` | `Opus` | the `Co-Authored-By: Claude <family>` trailer of the merge commit (letters only, no version digits; `ml.sh` refuses anything else) |
| `SC` | empty | set to `1` after a sync confirmation: `ml.sh` also waits for `merge-gate` and runs `merge-ready --sync-confirm` |

The repository root is taken from the script's location; no path is fixed. Test: `node --test 'tools/lead/**/*.test.mjs'`
(syntax of every script, no absolute `/tmp/` or `/home/` path, the trailer and PR-number guards) and
`lead-guards.test.mjs` (offline, a stub `gh`: `ml.sh` merges only on `READY`; `sconf.sh` and `syncgo.sh` post no review
themselves; the sync checks of `--sync-confirm` refuse a head change that is not a mechanical merge of `main`) and
`batch.test.mjs` (offline, fake `gh`, `git` and merge-ready: selection, the test PR's CI, green merge on exact heads,
halving a red group, a moved `main` or a new failure stops) and `batch-security.test.mjs` (merge-time conditions,
`main` moved before, during or under a merge, cleanup of the test branch, CI fails closed, arguments).
