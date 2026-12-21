# Merge checklist (step 6)

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-21

Read when you are about to merge. Merge conditions and approvals: AGENTS.md step 7 and
[merge rules](../../../references/merge-rules.md).

Merge (squash) only when all hold on the **current head SHA**:
- **CI green**: every check run `success` or `skipped` (a head with no check runs yet is not finished; an older
  failure replaced by a later green run: [sync confirm](merge-sync-confirm.md)). A draft whose
  `heavy-tests-deferred` ran is not green yet: its integration tests and `e2e` start when it is marked ready.
  Wait for several PRs with one background command and read its output when it exits: `node tools/pr-rules/merge-ready.mjs --wait <PR> [<PR>…]`
  (without `--wait` it checks once). It prints one line per condition, `READY` / `NOT READY` per PR, and the
  comments since the last review; `READY` is not the merge: the rules below still apply.
- the latest `Verdict: Ready` names that exact SHA, for `sensitive` also the latest `Security verdict: Ready`; any
  later commit needs a re-review (exceptions: «The lead confirms a sync itself» and «The lead's check of a Документи
  PR» below);
- no owner «stop» or question on the PR: before every merge read its comments (`READ` lines) and the review bodies.

**The merge itself**: `node tools/pr-rules/automerge.mjs <PR> [--worktree <path>] [--sync-confirm]`, as a background
command; read its `READ` lines before you start it. It marks a draft ready (this starts the heavy tests), waits for CI on the
head, runs the same checks, merges with squash on the exact head and resets the main clone and the worktree to the new `origin/main`;
it prints `MERGED …`, `LEAD open PRs: N of 15` and `LEAD open PRs by release: … M of 5` (SKILL.md §3), or `FAIL` lines and `NOT MERGED`. State of all open
PRs in one call: `node tools/pipeline-status/index.mjs [<PR> …]`.

**Order**: code PRs with Ready before docs PRs; a docs PR with decisions that code depends on — at once. Among code
PRs, a `sensitive` PR whose verdict is expected within ≈ 1 h merges first; if not so soon, merge the ready PR at once.
While a `sensitive` PR in security review or a fix round is open, do not merge ahead of it a PR whose files intersect
its files, unless that PR fixes a red `main` or a security issue, or the owner says otherwise.

**Sync only when needed**: when the PR conflicts (`mergeable_state` `dirty`), GitHub refuses the merge, or `main`
changed since the PR's merge-base any of: the PR's own files, `packages/api-contract/**` other than `openapi.json`
and `src/schema.ts`, `apps/api/module-rules.json`, migrations of a module the PR touches. `merge-ready.mjs <PR>`
prints `no sync needed` → merge, even with `behind_by` > 0, no confirmation; `sync: <file> (<reason>)…` → the
`sync-branch` skill (merge, never rebase), then a confirmation on the new head: the lead's own (below) or a round
(`review-pr` «6. Confirmation rounds»). A branch that updates from `main` with no conflicts and no regenerated files
the lead updates itself, otherwise an agent; when a fix round is due anyway, the fix agent syncs. **A red `main` is
the top priority**: stop merging, start `investigate-ci-failure` on `main`, merge again only when `main` is green.

**Batch merge** (owner, 2026-12-17; script 2026-12-20): when 2–5 PRs are Ready except for the sync line, with
disjoint files, check them together instead of syncing each: `node tools/lead/batch.mjs N N […]` (background; each PR
already marked ready, its heavy tests run; same env as `ml.sh`; [tools/lead](../../../../tools/lead/README.md)). It builds one test branch from the current `main` (a
draft PR, never merged, closed and deleted afterwards). Green, and `main` moved only by the group's own merges → each
PR is squash-merged on its own head without a sync, as long as `merge-ready` shows no failure other than the sync
line. Red → the group is split in halves and checked again on the current `main`; the PR red alone (`CULPRIT`), and
any PR stopped by another failure, a moved `main` or a changed head → the normal path above. Reviews stay per PR. Read the `READ` lines it prints at `GROUP` (run `--dry-run` first): a comment posted before the
start is not checked by the script.

**The lead confirms a sync itself**, with no agent, only when `merge-ready.mjs --sync-check <old> <new>` prints
`unchanged` (a `sensitive` PR: with `--sensitive`, also `ok`) and CI is green on `new`: it posts a PR **review**
(`Reviewed head: <new>`, both SHAs, the output, `Verdict: Ready` last; for `sensitive` two reviews and one body line).
`--sync-confirm` (on `merge-ready.mjs` or `automerge.mjs`) does it for you; otherwise a confirmation round.
Conditions per kind of PR and the review text: [sync confirm](merge-sync-confirm.md) (read before you confirm).

**The lead's check of a Документи PR** (tier Документи, [merge rules](../../../references/merge-rules.md),
«Review tiers»): no review session; the lead reads the diff and posts a PR review on the head with
`Reviewed head: <sha>`, this list and `Verdict: Ready` on its own last line: every file passes `isDocsOnly` and none
is under `docs/requirements/`, `.claude/` or `AGENTS.md`; owner words are quoted exactly and nothing says «схвалено»
beyond them; lead decisions carry the `Рішення ведучого (…; власник не схвалював; …)` form; links resolve;
«Оновлено» lines are updated; plan rows match the merged PRs.
