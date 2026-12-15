# Merge checklist (step 6, full text)

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-10

Read when you are about to merge. The merge conditions and approvals themselves: AGENTS.md step 7 and
[merge rules](../../../references/merge-rules.md) (including «Merge on Ready, follow up separately»).

6. **Merge** (squash) only when all hold on the **current head SHA**:
   - CI green (a path-skipped job counts as passed, `.claude/references/ci-minutes.md`). Wait for the CI of
     several PRs with one background command, not a turn per PR; read its output when it exits:
     `node tools/pr-rules/merge-ready.mjs --wait <PR> [<PR>…]` polls every 60 s until all check runs of every PR
     are completed, then prints one line per condition and `READY` / `NOT READY` per PR. Every check run must be
     `success` or `skipped` (a head with no check runs yet counts as not finished). An older `failure` of a non-security job (e.g. `traceability` after a PR-body fix) is replaced by a green run of the same job from a later event of the same workflow on the same head; `secrets` / `security` failures and a re-run of the old event are not. Without `--wait` the script
     checks once; it also reports the conditions below on the current head (verdicts, `owner-decision` line,
     `mergeable_state`, sync check, size rule of AGENTS.md step 5 without `size-exception` (put via the app: the owner-decision line in the body), a third «Changes requested» round
     of one kind: after it the PR is closed and the work is redone in smaller parts, no exception) and lists the comments since the last review; `READY` is not the merge itself: the lead still
     applies the rules in this file;
   - **The merge itself**, once the rules below hold: `node tools/pr-rules/automerge.mjs <PR> [--worktree <path>]
     [--sync-confirm]` (a background command) marks a draft ready, waits for CI on the head, runs the same checks
     (a cancelled run of any job counts when a run of the same name and app succeeded on that head and started
     later, a newer replacement after a `cancel-in-progress` cancel; without one it stays red), merges with squash
     on the exact head SHA and resets the main clone and the worktree to the new `origin/main`. It prints `MERGED …` and
     `LEAD open PRs: N of 7` (SKILL.md §3), or the `FAIL` lines and `NOT MERGED`; read its `READ` lines (owner «stop» or questions) before you start it. It is the only merge path: no private script, no manual merge (owner, 2026-12-10, proposals 1–2);
   - State of all open PRs in one call (head, CI, verdicts on the head, `behind_by`, `mergeable_state`, labels): `node tools/pipeline-status/index.mjs [<PR> …]`.
   - the latest `Verdict: Ready` names that exact SHA, and for `sensitive` the latest `Security verdict: Ready`
     too; any later commit needs a re-review of that commit (exception: «The lead confirms a sync itself» below;
     a PR of the tier Документи: «The lead's check of a Документи PR» below);
   - for `owner-decision` PRs the body and the decision log record the owner's decision; cloud or production
     actions need the owner's approval (AGENTS.md step 7);
   - no owner «stop» or question on the PR: you are not subscribed to it (SKILL.md step 3), so before every merge
     read its comments (the script lists those since the last review: `READ` lines) and the
     review bodies.
   **Order**: code PRs with Ready before docs PRs (else their syncs repeat, #203); a docs PR with decisions that
   code depends on — at once. Among code PRs, a `sensitive` PR whose verdict is expected within ≈ 1 h merges first
   (the other is synced after it); if not so soon, merge the ready PR at once. While a `sensitive` PR in security
   review or a fix round is open, do not merge ahead of it a PR whose file list intersects its files; merge that
   PR after it, unless it fixes a red `main` or a security issue, or the owner says otherwise.
   **Sync only when needed** (full syncs and their review rounds were the largest waste).
   Before every merge check `mergeable_state` (`dirty` is a conflict, CI
   does not run on it, #249; `unknown` → ask again after a few seconds; the script does it) and run the check below. Sync only when the
   PR conflicts, when GitHub refuses the merge, or when `main` changed since the PR's merge-base any of: the PR's own
   files, `packages/api-contract/**` other than `openapi.json` and `src/schema.ts`, `apps/api/module-rules.json`, or
   migrations of a module the PR touches. `packages/api-contract/openapi.json` and `src/schema.ts` need no sync by
   themselves: «Contract check on main» (`.github/workflows/main-contract-check.yml`) runs `pnpm contract:check` and
   `pnpm typecheck` after every push to `main`, so a broken contract or a client that no longer compiles shows up at
   once as a red `main`. Otherwise merge with `behind_by` > 0, no sync, no confirmation (CI green and the verdicts on the PR's own head as above).
   CI on `main` after every merge catches the rest: **a red `main` is the top priority** — stop merging,
   start `investigate-ci-failure` on `main`, merge again only when `main` is green. The daily check of `main`
   (ADR-0008) stays. The check is part of `node tools/pr-rules/merge-ready.mjs <PR>`; its line reads
   `no sync needed` or `sync: <file> (<reason>)…` (a missing or truncated file list counts as sync).
   `no sync needed` → merge; anything else → the `sync-branch` skill (merge, never rebase), then a confirmation on the
   new head: the lead's own («The lead confirms a sync itself» below) or a round (`review-pr` «6. Confirmation
   rounds»). A branch that updates from `main` with no conflicts and no regenerated files the lead updates itself (as
   #255, #256), otherwise an agent; when a fix round is due anyway, the fix agent syncs (SKILL.md step 4); a
   `sensitive` PR's confirmation round goes to one agent for both verdicts (SKILL.md step 5).
   **The lead confirms only a sync with an unchanged diff.** An author's fix after «Changes requested» is confirmed
   only by a reviewer agent (`review-pr` «6. Confirmation rounds»); the only exception is a fix that `patch-equal.mjs`
   reports `equal` to the reviewers' patches (SKILL.md step 5; `sensitive` PRs under its conditions). Otherwise a lead's `Verdict: Ready` does not
   count on a head with an author commit after «Changes requested» not covered by a later reviewer agent's verdict.
   **The lead confirms a sync itself**, with no agent, only when `merge-ready.mjs --sync-check <old> <new>` prints
   `unchanged` (a `sensitive` PR: `--sensitive` too, `ok`) and CI is green on `new`; it posts a PR **review**
   (`Reviewed head: <new>`, both SHAs, the output, `Verdict: Ready` last; for `sensitive` two reviews and one body
   line). `--sync-confirm` (on `merge-ready.mjs` or `automerge.mjs`) does it for you, else a confirmation round.
   Conditions per kind of PR (docs-only, code without `sensitive`, `sensitive`), the command output and the review
   text: [sync confirm](merge-sync-confirm.md) (read before you confirm).

   **The lead's check of a Документи PR** (tier Документи, [merge rules](../../../references/merge-rules.md),
   «Review tiers»):
   no review session; the lead reads the diff and posts a PR review on the head with `Reviewed head: <sha>`, this
   list and `Verdict: Ready` on its own last line: every file passes `isDocsOnly` and none is under
   `docs/requirements/`, `.claude/` or `AGENTS.md` (those keep their own review); owner words are quoted exactly as
   given and nothing says «схвалено» beyond them; lead decisions carry the `Рішення ведучого (…; власник не
   схвалював; …)` form; links resolve; «Оновлено» lines are updated; plan rows match the merged PRs.
