# The lead confirms a sync itself (detail)

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-23

Read when you confirm a sync yourself. The rule: [merge checklist](merge-checklist.md), «The lead confirms a sync
itself». A light PR needs no confirmation ([merge rules](../../../references/merge-rules.md), «Light PR»);
`--sync-confirm` posts nothing for it.

`old` = the reviewed head, `new` = the head after the sync, both fetched. `node tools/pr-rules/merge-ready.mjs
--sync-check <old> <new>` prints `unchanged` or `changed`; with `--sensitive` it also prints `ok` or the failed
conditions. The lead posts a PR **review** (not a comment): `Reviewed head: <new>`, both SHAs, the command and its
output, `Verdict: Ready` on its own last line. It applies only to (any other output, a changed diff or conflicts → a
confirmation round by an agent):
- **a docs-only PR**: every file passes `isDocsOnly` (`tools/pr-rules/lib/ci-paths.mjs`), no `sensitive` label, and
  `main`'s changes do not touch its files;
- **a code PR without `sensitive`** but with `owner-decision`, whose diff against its merge-base is byte-identical before and after the sync
  (`unchanged`), CI green on `new`;
- **a `sensitive` PR** when all hold: every merge since the reviewed head is mechanical (`git merge-tree` = the
  commit's tree) and nothing else was committed, the patch-id of the PR's diff against `main` is unchanged, no file
  `main` brought is among the PR's files, CI is green on `new`, `main` brought no foundation file
  ([merge rules](../../../references/merge-rules.md), «Foundation files»), and `--sensitive` prints `ok`. The lead
  posts **two** reviews on `new` (`Verdict: Ready`, then `Security verdict: Ready`), each with both SHAs and the
  output, and adds one body line: «Синхронізацію підтвердив ведучий: механічна, patch-id незмінний, без перетину, без
  файлів фундаменту, CI зелена (`<new>`)». Any condition not met → a full re-review (SKILL.md step 5).

`--sync-confirm` (on `merge-ready.mjs` or `automerge.mjs`) does all of this when the latest verdicts are Ready on one
older head and every commit since is a mechanical merge of `main`; otherwise it posts nothing and prints why.

## Older failure replaced by a later green run

An older `failure` of a non-security job is replaced by a green run of the same job from a later event of the same
workflow on the same head; `secrets` / `security` failures and a re-run of the old event are not. A cancelled run
counts when a run of the same name and app succeeded on that head and started later; otherwise it stays red.
