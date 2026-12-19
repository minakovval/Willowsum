---
name: fix-review-findings
description: Apply the findings of the review-pr and security-review reviews to a Willowsum PR — reviewer tests first, then their patches, one fix commit, updated PR body, head SHA reported. Use when the lead asks the implementing agent to fix review findings on its PR.
---

# Fix review findings

**Створено:** 2026-11-12 · **Оновлено:** 2026-12-19

Input: a PR number, the review IDs to address, and the lead's decisions where reviewers disagree. Output: one pushed fix
commit that fixes every blocking item, the new head SHA.

## 1. Load

1. `git pull --ff-only` on the PR branch (in its worktree); on a conflict with `main` stop; rebase only if the lead asks.
2. Each review **in full** (list summaries are cut): `gh api repos/{owner}/{repo}/pulls/<n>/reviews/<id> --jq .body`.
3. The reviewers' output files (scratchpad paths named in the review), with their `// ===== FILE: <repo path> =====`
   headers.

## 2. Apply, tests first

1. Add the reviewers' tests to the named paths first and run them: `it.fails` tests pass while the defect exists; a plain
   test fails.
2. Apply the reviewers' patches (or write the fix yourself when only the failing path is given).
3. Flip each `it.fails` to `it` once its fix is in; it must pass.
4. Conflicting patches → the lead's decision from the request; none → ask the lead. Apply ready patches as given; one
   that cannot be (fails, deadlocks, needs a different design) → stop and report «deviates from patch: <which, why>».
   Do not improvise.
5. Never weaken, skip or delete a test; never edit an acceptance test unless the requirement changed. An intermittent
   failure needs a root cause (reproduce, compare with `main`), never «load», «flake» or «timeout under load»; if not
   found, list it under «Follow-ups» with the evidence. Never skip, quarantine or raise a timeout without a stated basis.
6. A finding or patch against a release view (`<ID>.<release key>.md`) is applied to the source `<ID>.md` (the same line,
   tagged to the releases the finding names), then `node tools/req-check/index.mjs --views`. A moved item goes through
   `--move` (`change-requirement`), its warnings handled in the same commit. New tests go into «Перевіряється» of the
   source.

## 3. Non-blocking

Fix the small non-blocking items in this round. Under «Follow-ups» only an item about money, data or security, or one
that breaks a requirement item; the lead opens the issue. A decision this round records (the lead's choice between
patches, a small detail) goes into a **new** file `docs/decisions/log/YYYY-MM-DD-<slug>.md`.

## 4. Check

Before tests: `pg_lsclusters`; if the cluster is down, `pg_ctlcluster 16 main start`. Run what the changed code needs:
`cd <worktree> && pnpm typecheck`, `pnpm lint`, the unit tests of the changed packages; integration tests only of the
changed test files (`implement-requirement` §4) when the database is involved — the full integration and e2e suites run
only in CI (owner, 2026-12-19) (without Docker, prefix `WS_TEST_PG_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres`); a fix
that changes a screen: `implement-requirement` §4 «Screen change: affected e2e specs»; `node --test tools/pr-rules` /
`tools/req-check` when those changed; when requirements, «Перевіряється» or `tools/req-check` changed, also `--views`
and `--check-mentions` (0 errors, views committed; traceability files and the report are not committed); the local
secret-shaped literal check. Servers, databases and processes: only your slot's ports and your own PIDs —
[own ports](../../references/own-ports.md) (read when you start any of them).

## 5. Push and report

Scratchpad files only under `pr<n>-fix/`. Before every push and body change:

```
git fetch origin main
node tools/pr-rules/index.mjs local --title "<the PR title>" --body-file <scratchpad>/pr<n>-<role>/body.md
```

Exit 0 required; tick «Sensitive areas touched» if it lists `sensitive`; record the owner decision if it lists
`owner-decision` — [details](../../references/local-pr-checks.md) (read when the output is unclear). GitHub 502 / 503 /
«token store unavailable» → [retry rules](../../references/github-errors.md) (read when it happens).

1. Update the PR body (from a file you checked is yours for this PR): criteria → tests table if tests were added,
   «Follow-ups».
2. One fix commit for the round (`<ID>: address review round <n>`, trailers of AGENTS.md «Process» item 4), plus a
   separate sync merge commit when the branch is behind `main`; WIP commits during the round are fine; push. Pushing to
   the PR's branch needs no separate approval; if the permission classifier refuses, stop and report it.
3. **Report to the lead**, once, at most 5 lines, in this order — `PR: <url>`, `Head: <full SHA>`, `Result: <blocking
   items fixed: count, and the fix commit>`, `Blockers: <… or —>`, `Owner questions: <… or —>`. Everything else goes in
   the PR body.
