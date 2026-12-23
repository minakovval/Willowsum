---
name: sync-branch
description: Bring a Willowsum working branch up to date with origin/main by merging — conflicts resolved by understanding both sides, generated files regenerated, auto-merged hunks checked, checks run, merge commit message, reviewer confirmation. Use when a PR branch is behind main or conflicts with it.
---

# Sync a branch with main

**Створено:** 2026-11-12 · **Оновлено:** 2026-12-23

Input: a working branch in its own worktree. Output: the branch containing `origin/main`, checks green, one merge commit
pushed, the reviewers' confirmation requested on the new head.

## 1. Merge

1. Work only in the branch's own worktree. Commit or stash your changes first. Scratchpad files only under a prefix unique to
   the PR and role (`pr153-sync/`).
2. `git fetch origin main`, then `git merge origin/main`.
3. **Never rebase, never force-push** (every verdict names the exact head SHA). If the merge goes wrong:
   `git merge --abort` and start again; do not reset published commits.

## 2. Conflicts

1. Read both sides before editing: `git log origin/main --not HEAD -- <file>` and `git diff HEAD...origin/main -- <file>`.
   Keep the intent of both; never take «ours» or «theirs» wholesale to make a conflict go away.
2. A conflict between the branch and a requirement or rule that main changed: AGENTS.md «Ambiguity» (real product
   question → stop and write it in the PR body for the owner).
3. Requirements: resolve conflicts **only in the sources** (`<module>/<ID>.md`). Keep both sides' lines with their
   release tags; where both changed the same line, merge the text and keep the tag each side meant (a line `--move`
   retagged on one side and reworded on the other gets the new tag and the new text). In the «Перевіряється» lines take
   the **union** of both test lists (no duplicates, paths still existing), per tagged line.
4. Release views (`<ID>.<release key>.md`): **never hand-merge a view**. Take either side, then regenerate (§3).
5. Never weaken or delete a test to make the merge pass.
6. Decision log: two branches that picked the same file name → rename yours with a numeric suffix (`-2`). A conflict in
   the archive `docs/decisions/state-2026-11-05.md`: keep both sides' entries. A decision you record while syncing goes
   into a new file in `log/`.

## 3. Generated files

After the sources (and their «Перевіряється» lines) are merged — and also when git merged without a conflict but either
side changed a source — regenerate and `git add` the views:

1. `node tools/req-check/index.mjs --views` (0 errors);
2. `node tools/req-check/index.mjs --check-mentions`.

`docs/traceability/` and `docs/validation/req-check-report.md` are not committed: an old branch that still tracks them
removes them in the merge (`git rm -r --cached docs/traceability docs/validation/req-check-report.md`).

## 4. Look at the auto-merged hunks

A merge without conflicts can still be wrong: read every hunk of the files both sides changed and grep for the old forms
of anything `main` renamed or removed — [how](references/auto-merged-hunks.md) (read whenever both sides changed a file).

## 5. Check

- `pnpm typecheck`, `pnpm lint`, `pnpm test`;
- `node --test tools/req-check` (and `node --test tools/pr-rules` when the merge touched them);
- the integration tests of the touched modules on your own test database: `pnpm db:test run -- pnpm test:integration`
  (without Docker: `WS_TEST_PG_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres`; `infra/local/README.md`, «Test
  database per agent»); do not start two runs at once;
- the local secret-shaped literal check (what the CI job `secrets` checks).

Servers, databases and background processes: only your own — [own ports](../../references/own-ports.md) (read when you
start any of them).

## 6. Commit and push

1. Conclude the merge with `git commit` (not `--no-edit` when the branch's own code changed).
2. The message names what the merge changed **in the branch's own code**: files you edited to adapt to main, conflicts
   resolved and how, regenerated files. Subject `Merge origin/main into <branch>`. A merge that touched nothing of the
   branch's own code says so in one line.
3. End with the trailer lines of AGENTS.md «Process» item 4; then a normal `git push` (never `--force`).

**Local PR checks before every push and body change**, with the PR's current body
(`gh api repos/{owner}/{repo}/pulls/<n> --jq .title,.body`; the merge can change the labels and the «Sensitive areas
touched» box it needs):

```
git fetch origin main
node tools/pr-rules/index.mjs local --title "<the PR title>" --body-file <scratchpad>/pr<n>-<role>/body.md
```

Exit 0 required; tick «Sensitive areas touched» if it lists `sensitive`; record the owner decision if it lists
`owner-decision` — [details](../../references/local-pr-checks.md) (read when the output is unclear). GitHub 502 / 503 /
«token store unavailable» → [retry rules](../../references/github-errors.md) (read when it happens).

## 7. Reviewer confirmation

Every merge into a PR with a verdict needs a confirmation on the new head SHA, except on a light PR
([merge rules](../../references/merge-rules.md), «Light PR») — [what to ask for](references/confirmation.md)
(read after every merge). Whether to sync at all and when the lead confirms a sync itself:
[merge checklist](../pr-pipeline/references/merge-checklist.md), «Sync only when needed», «The lead confirms a sync
itself».

**Report to the lead** (form: `implement-requirement`, «Stop and hand over»), once, at most 5 lines: `PR: <url>`,
`Head: <full SHA>`, `Result: <what the merge changed in the branch's code; checks>`, `Blockers: <… or —>`,
`Owner questions: <… or —>`. Conflict details go in the merge commit message or the PR body.
