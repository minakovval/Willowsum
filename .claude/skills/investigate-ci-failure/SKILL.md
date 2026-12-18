---
name: investigate-ci-failure
description: Investigate a red or blocked Willowsum CI run on a PR — reproduce locally, check whether `main` fails too, at most one re-run, find the root cause, then show the failing run and the same check green after the fix. Covers billing or infrastructure blocks (annotation messages) and a description-check failure caused by a lost PR body. Use when a CI job fails or does not run on a PR.
---

# Investigate a CI failure

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-18

Input: a PR and its failing (or never started) run. Output: the root cause, a fix (or a follow-up with the evidence for
the lead, who opens the issue) and the same check green on the new head, or a report that CI cannot run. «Load», «flake»
or «timeout under load» is never a cause. Never skip, quarantine or raise a timeout without a stated basis, and never
weaken a test to get green. Scratchpad files only under a prefix unique to the PR and role (`pr153-ci/`).

## 1. Read the run

1. Head SHA and runs (REST): `gh api repos/{owner}/{repo}/pulls/<n> --jq .head.sha`, then
   `gh api repos/{owner}/{repo}/commits/<sha>/check-runs`; the run: `gh run view <run id> --json jobs,conclusion,headSha`;
   failing logs: `gh run view <run id> --log-failed`. A run on an older head is history, not the state.
2. Annotations first: `gh api repos/{owner}/{repo}/check-runs/<job id>/annotations`; they name the special cases of §4.
3. Note the job, step, test name, the first error line and the run link for the report.

## 2. Reproduce

1. In the PR's worktree (or your own, `git worktree add <scratchpad>/pr<n>-ci/worktree <head SHA>`), run the same
   command as the failing step in `.github/workflows/` (same filter and flags), not a wider suite. Integration tests,
   and every repeated or load run of them, only through `pnpm db:test run -- …` (`infra/local/README.md`; without
   Docker, `WS_TEST_PG_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres`), never a hand-made database.
2. **Is `main` red too?** Run the same command on `origin/main` and look at the latest runs on `main`
   (`gh run list --branch main --limit 5`, and the daily check). Red on the base → not this PR's failure: say so, link
   the run on `main`, find the issue or list it for the lead; do not fix it inside an unrelated PR unless the lead asks.
3. Not reproduced locally: compare the CI environment (Node, pnpm, Postgres versions, env variables, which tests run
   together and in what order, the step's timeout). Run the suite the way CI runs it, repeatedly if the failure is
   intermittent, until it shows.
4. **At most one re-run** (`gh run rerun <run id> --failed`), only to collect evidence, never as the fix. Green after a
   re-run is still a failure without a cause: keep going, and add it to the register in #610
   ([flaky tests](../../references/flaky-tests.md), «Register»).

Servers, databases and background processes: only your own — [own ports](../../references/own-ports.md) (read when you
start any of them).

## 3. Root cause and fix

1. Find the mechanism: the input, shared state or timing that makes the check fail.
2. Fix the cause, with a test that fails before the fix when possible. A timeout changes only with a stated basis
   (measured duration, what the test does).
3. Cause outside this PR or too large for it: list it for the lead with the evidence (run link, log lines, how to
   reproduce, what was ruled out); the PR waits or the lead decides.
4. Show both: the failing run (link and error line) and the same check green after the fix (the new run on the new
   head, or the local command with its output when CI cannot run, marked as local). The fix commit is reviewed like any
   other (`review-pr` «6. Confirmation rounds»).

## 4. Special cases

- **Billing or infrastructure block.** Annotations such as «The job was not started because recent account payments
  have failed or your spending limit needs to be increased», a runner or service outage, or a job that never starts:
  not a code failure. No re-run loop, no code change. Report to the lead with the annotation text and run link
  ([CI cannot run](../../references/stacked-and-blocked.md)). Local runs never count as CI.
- **Description check failed after a lost PR body.** The job `traceability` fails with «The description has no
  «## Requirement» section» or similar while the PR had a full body: another agent may have PATCHed it. Compare the
  current body (`gh api repos/{owner}/{repo}/pulls/<n> --jq .body`) with the intended one; restore it from the file you
  wrote for this PR (check it names this PR) or from the PR history. Editing the body starts a new run by itself; a
  re-run of the old run reads the old body and fails again. Record what happened in the report.
- **Path-skipped jobs.** A `skipped` job passes only when `tools/pr-rules/lib/ci-paths.mjs` says the PR did not need
  it ([CI minutes](../../references/ci-minutes.md)); a wrong skip is a `ci-paths` bug, not a pass.

GitHub 502 / 503 / «token store unavailable» → [retry rules](../../references/github-errors.md) (read when it happens).

## 5. Report

**Report to the lead** (form: `implement-requirement`, «Stop and hand over»), once, at most 5 lines: `PR: <url>`,
`Head: <full SHA>`, `Result: <failing run link, job, error line; cause; base red or not; the check green on the new head
(run link), or «CI cannot run» with the annotation>`, `Blockers: <… or —>`, `Owner questions: <… or —>`. Everything
else goes in the PR body.
