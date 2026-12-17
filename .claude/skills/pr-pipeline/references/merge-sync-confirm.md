# The lead confirms a sync itself (detail)

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-10

Moved without change from `merge-checklist.md` to keep the counted rules within their limit; not counted. The
checklist keeps the rule in one paragraph. Read when you confirm a sync yourself.

**The lead confirms a sync itself**, with no agent, posting a PR **review** (not a comment, so the daily check
of `main`, ADR-0008, finds a verdict on the merged head): `Reviewed head: <new>`, both SHAs, the command below and
its output `unchanged`, and `Verdict: Ready` on its own last line. It applies to (any other output, a changed
diff or conflicts → the usual confirmation round by an agent):
- **a docs-only PR**: every file passes `isDocsOnly` (`tools/pr-rules/lib/ci-paths.mjs`:
  `docs/`, `design/`, `.claude/`, root `*.md`), no `sensitive` label, and `main`'s changes do not touch its files;
- **a code PR without `sensitive`**
  whose diff against its merge-base is byte-identical before and after the sync, with CI green on the new head;
- **a `sensitive` PR** when all hold: every merge since the reviewed head is mechanical (`git merge-tree` = the commit's tree) and
  nothing else was committed, the patch-id of the PR's diff against `main` is unchanged, no file `main` brought
  is among the PR's files, CI is green on the new head, **and** `main` brought no foundation file
  ([merge rules](../../../references/merge-rules.md), «Foundation files»). Run the second command below too; it
  must print `ok`. The lead posts **two** reviews on the new head (`Verdict: Ready`, then `Security verdict:
  Ready`), each with both SHAs and the output of both commands, and adds one line to the PR body: «Синхронізацію
  підтвердив ведучий: механічна, patch-id незмінний, без перетину, без файлів фундаменту, CI зелена (`<new>`)».
  Any condition not met → a full re-review (SKILL.md step 5).
`old` = the reviewed head, `new` = the head after the sync, both fetched:
`node tools/pr-rules/merge-ready.mjs --sync-check <old> <new>` (fetches `origin/main`) prints `unchanged` or `changed`.
It compares the PR's full diff, with full blob hashes, before and after the sync: identical only when the file
set, the base blobs (so `main` did not touch them) and the result blobs all match. CI must still be green on
`new`. For a `sensitive` PR also run the second command (same `old`, `new`; from the repository root):
`node tools/pr-rules/merge-ready.mjs --sync-check <old> <new> --sensitive` runs both commands and prints
`unchanged|changed`, then `ok` or the failed conditions.
`--sync-confirm` (on `merge-ready.mjs` or `automerge.mjs`) does all of this for you: when the latest verdicts are
Ready on one older head, every commit since is a merge of `main` whose tree equals `git merge-tree --write-tree`
of its parents, CI is green, the output is `unchanged` (and `ok` for `sensitive`), it posts the review(s) above
and, for `sensitive`, the body line; otherwise it posts nothing and prints why (→ a confirmation round).


## Older failure replaced by a later green run

An older `failure` of a non-security job (e.g. `traceability` after a PR-body fix) is replaced by a green run of the same job from a later event of the same workflow on the same head; `secrets` / `security` failures and a re-run of the old event are not.

## One-time gate exception (owner 2026-12-17)

The label `gate-exception` (`GATE_EXCEPTION_LABEL` in `tools/pr-rules/lib/merge-ready.mjs`) lifts only two `merge-ready` FAILs: a truncated or unreadable PR files list in the size line (then `size-exception` must count too) and the third «Changes requested» round. It counts under the rule of `size-exception`: the latest `labeled` event is by the repo owner, and either not via an app, or via an app and the PR body has a «Рішення власника (YYYY-MM-DD): … gate-exception …» line. Events unread, no owner, another login or no line fail closed. CI, verdicts, sync and the model line are unchanged. Decision: `docs/decisions/log/2026-12-17-gate-exception-1857.md` (#1857 only); otherwise «no exception» stands.
