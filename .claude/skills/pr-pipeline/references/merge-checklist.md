# Merge checklist (step 6)

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-31

Read when `mq.sh` refuses a PR or the branch needs a sync. Conditions: [merge rules](../../../references/merge-rules.md).

- **See what is missing**: `node tools/pr-rules/merge-ready.mjs <PR>` prints one line per condition and the comments since
  the last review; `--wait` waits for CI. A draft whose `heavy-tests-deferred` ran is not green yet: mark it ready.
- **Merge**: only `tools/lead/mq.sh` or `node tools/pr-rules/automerge.mjs <PR>`, squash on the exact head. Read its
  `READ` lines: an owner's «stop» or question stops the merge.
- **A red `main` is the top priority**: stop merging, `investigate-ci-failure` on `main`.
- **Order**: a PR that fixes `main` or security first, then what is Ready; not ahead of a `sensitive` PR in review that
  changes the same files.

## Sync only when needed

A sync (`sync-branch`: merge, never rebase) is needed when the PR conflicts, GitHub refuses the merge, or
`merge-ready.mjs` prints `sync: <file> (<reason>)`; `no sync needed` → merge even when the branch is behind. The text
catalogues (`uk.ts`, `en.ts`) alone need none when they merge cleanly and their keys hold (`lib/texts-merge.mjs`).

After a sync a light PR needs nothing but green CI. A full PR needs Ready on the new head:
- **The lead confirms a sync itself**: `merge-ready.mjs <PR> --sync-confirm` (`automerge.mjs` and `mq.sh` take it too)
  posts the reviews when every commit since the reviewed head is a mechanical merge of `main`, the PR's own diff is
  unchanged and, for `sensitive`, `main` brought no foundation file and no file of the PR. Otherwise it posts nothing
  and says why.
- In every other case: a confirmation by a fresh reviewer agent (`review-pr` «6. Confirmation rounds»).

## Batch merge

2–5 PRs that are ready except for the sync, with no shared files: `node tools/lead/batch.mjs N N […]` checks them with one
full run in a draft test PR and merges each ([README](../../../../tools/lead/README.md)).

## Older failure replaced by a later green run

An older `failure` of a non-security job is replaced by a green run of the same job from a later event of the same
workflow on the same head; `secrets` / `security` failures and a re-run of the old event are not. A cancelled run counts
when a run of the same name and app succeeded on that head and started later.
