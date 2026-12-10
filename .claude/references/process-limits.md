# Process limits: how to check and apply them

**Створено:** 2026-11-16 · **Оновлено:** 2026-12-10

Read when a PR adds text to the lead's rules, when you sort follow-ups, or when a
review finds a security defect that will not be fixed in the same PR (the weekly review: [weekly review](weekly-review.md)). The rules themselves are in the files named
in each heading; this file only says how to apply them.

## Follow-ups (`pr-pipeline/SKILL.md`, step 9)

No count of open follow-ups schedules a sweep. A money, data-loss or security follow-up → its own issue at once,
opened by the lead; the rest → one issue per module («Доробки: <модуль>»), each new item a line in its body. Open
money and data-loss issues get a plan row in the next plan-status PR (linked from the row); the rest are sorted once
into closed or the MVP list. A sweep (row `R`) runs only when the lead proposes it and the owner agrees. A defect
gets the label `bug`, a debt `tech-debt`, with the body lines, severity and reserves of
[defects and debt](../../docs/process/defects-and-debt.md); the open `follow-up` issues are triaged once into debt,
defect or closed (owner, 2026-12-03).

## Size of the rules (`pr-pipeline/references/lead-communication.md`, «Rule text»)

The limit is in **characters**, not lines (long lines had made the old line limit meaningless): the ten files the
agents read together stay within **105 000 characters**.

```bash
cat AGENTS.md .claude/skills/{implement-requirement,review-pr,security-review,fix-review-findings,screen-from-canvas,pr-pipeline}/SKILL.md \
  .claude/skills/pr-pipeline/references/{merge-checklist,restarts,token-economy}.md | LC_ALL=C.utf8 wc -m   # at most 105000
```

Other files in `.claude/references/` and in the skills' `references/` are not counted. The detail moved out of the counted files lives in `pr-pipeline/references/`: `token-accounting.md`, `lead-state.md`, `merge-sync-confirm.md`, `workflow-trial.md`. The author of a PR that
changes these files runs it before pushing; the reviewer repeats it. Over the limit → in the same PR move rarely
needed text to a reference outside the counted files, or delete what a later rule replaced, and add the table
«правило → нове місце» to the PR body. Inline history of the paragraphs the PR edits is removed only after
checking that the decision log has it (`grep -rn "<date or #PR>" docs/decisions/log/`); if it does not, add the
entry to the log first.

## Security detail of an unfixed defect

**Not in the skills until the import day** (owner, 2026-11-27): `review-pr`, `security-review`, `fix-review-findings`
and `pr-pipeline` do not mention it now; the rule lives only here. Until the import day the detail goes into the
issue or PR as usual. On that day the lead adds one line to those four skills (non-blocking finding with a
reproducible bypass, leak or loss: one line in the review, probe, test and patch to the scratchpad `keep/`, the
path in the report; `pr-pipeline` step 7: the unmerged probes are not posted but go to the advisory) and to
`new-lead-session.md` step 2 (`keep/` detail of an unfixed finding goes to its advisory), and links here.

**Applies from the import day**: the day of the first import of real bank statements into a running Willowsum (a
file the owner only works with outside Willowsum does not count). It has not happened yet. Until then the detail goes
into the issue or PR as usual and the steps below are not followed. The day is fixed by a decision-log entry quoting
the owner's words about that import. The lead keeps a reminder in «Lead state» to tell the owner one day before the import is ready; on that day it
moves the details already published of still-open defects into draft advisories (one line stays in the issue).

Applies to a finding that stays open in `main` after the merge (a «Follow-ups» item), when its probe, test or
description would let a reader reproduce the bypass, leak or loss. A finding fixed in the same PR is not covered.

1. The follow-up issue gets one line: module and the rule broken (e.g. «accounts: закриття рахунку не чекає
   проводок у черзі»), no steps, inputs or code.
2. The detail — the probe, test and patch the reviewer kept in the scratchpad `keep/` and named in its report to
   the lead (`review-pr` §5, `security-review` §6) — goes to a draft security advisory, visible only to the owner:
   ```bash
   # body.json: {"summary": "<same line>", "description": "<probe, steps, patch>", "severity": "medium",
   #             "vulnerabilities": [{"package": {"ecosystem": "other", "name": "willowsum"}}]}
   gh api -X POST 'repos/{owner}/{repo}/security-advisories' --input body.json --jq .html_url
   ```
   Link the advisory from the issue. Not yet tried in a cloud session: if the call is refused (403 or 404), do not
   retry and do not post the detail anywhere else — keep it in the scratchpad `keep/` and tell the owner at once.
3. When the fix is merged, add the fixing PR to the advisory's description and close the advisory.

## Protection of `main` (`.claude/references/merge-rules.md`)

The owner switches it on with [browser task 02](../../docs/ops/browser-tasks/02-main-protection.md). After that a
direct push or a merge with a red required check is refused by GitHub; the lead's merge steps do not change. If a
required check never starts on a PR, treat it as «CI cannot run» ([stacked PRs and CI that cannot run](stacked-and-blocked.md)).

## Re-reading debt (weekly review 57, proposal 7; owner «все як радиш», 2026-12-10)

Opus re-reads, as first reviews and inside the daily budget ([token economy](../skills/pr-pipeline/references/token-economy.md),
«Daily budget»; spread over days, not in one): #876, #882, #888, #890, and those of the 29 PRs whose first
`security-review` ran on Sonnet that carry `sensitive:money`, `sensitive:permissions` or `sensitive:encryption`
(`schema` is not in this debt). The lead collects the list from the labels (`gh api repos/{owner}/{repo}/pulls/<n>`)
before it starts, and records the finished ones in «Lead state». A PR with no such label needs no re-read.
