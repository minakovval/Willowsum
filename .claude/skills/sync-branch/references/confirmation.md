# Reviewer confirmation after a merge

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-18

Read when you request the reviewers' confirmation after a merge (`sync-branch` §7).

Every merge into a PR that has a reviewer verdict needs a confirmation on the new head SHA:

- the merge changed reviewed code of the PR (conflicts, adaptations, auto-merged files both sides touched) → the
  reviewers (a fresh agent, narrow brief: the merge commit's diff against the previous head restricted to the branch's
  own files, plus their previous findings) give a short confirmation with a verdict line that names the new head; a
  `sensitive` PR also needs the security reviewer's;
- the merge only brought in files outside the PR → a one-line check that the PR's own diff against `main` is unchanged
  (`git diff origin/main...HEAD --stat` before and after) and that the merge's tree equals a clean merge (the first
  output line of `git merge-tree --write-tree HEAD^1 HEAD^2` = `git rev-parse HEAD^{tree}`; `review-pr`
  «6. Confirmation rounds»).

The lead confirms without an agent when the merge checklist allows it
([merge checklist](../../pr-pipeline/references/merge-checklist.md), «The lead confirms a sync itself»; conditions per
kind of PR: [sync confirm](../../pr-pipeline/references/merge-sync-confirm.md)). Report both SHAs to the lead in the
fixed form of `sync-branch` §7.
