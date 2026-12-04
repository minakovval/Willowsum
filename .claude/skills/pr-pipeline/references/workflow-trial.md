# Workflow trial (pr-pipeline)

**Створено:** 2026-12-04 · **Оновлено:** 2026-12-04

Moved out of `pr-pipeline/SKILL.md` §1 without change except links (the size limit of the counted rules,
[process limits](../../../references/process-limits.md)). Read when you run a PR as a Workflow-tool script.

**Workflow trial** (10 PRs): each PR runs as one Workflow-tool script — author → `review-pr` ∥ `security-review` →
one fix → confirmation → CI wait (a red CI → the Sonnet agent of `pr-pipeline` step 3) → `merge-ready.mjs`; the script returns
`{pr, head, result, notes}`, you merge with `tools/pr-rules/automerge.mjs` ([merge checklist](merge-checklist.md)). Steps 2–6 stay the rules the script follows.
The script is `.claude/workflows/pr-cycle.js` (args `key`, `slot`, `branch`, `brief`, `scratchpad` required, models optional). Criteria, compared in #180:
≤ 3 lead wake-ups and ≤ 8 lead calls per PR, a second-round share not worse than 48 %, no merge without `READY`.
Outside a Workflow, a cheap Sonnet gate agent reads the agents' reports and wakes you only for a blocker, a reviewer
conflict or an owner question. Lead wake-ups per PR: `token-report wakes` ([token economy](token-economy.md),
«Token accounting»).
