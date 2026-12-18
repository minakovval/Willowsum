# Workflow trial (pr-pipeline)

**Створено:** 2026-12-04 · **Оновлено:** 2026-12-17

Read when you run a PR as a Workflow-tool script.

A PR may run as one Workflow-tool script, `.claude/workflows/pr-cycle.js` (args `key`, `slot`, `branch`, `brief`,
`scratchpad` required, models optional): author → `review-pr` ∥ `security-review` → one fix → confirmation → CI wait
(a red CI → the Sonnet agent of SKILL.md step 3) → `merge-ready.mjs` → `automerge.mjs`; SKILL.md steps 2–6 stay the
rules it follows. Criteria, compared in #180 (lead wake-ups per PR: `token-report wakes`): ≤ 3 lead wake-ups and ≤ 8
lead calls per PR, a second-round share not worse than 48 %, no merge without `READY`. Outside a Workflow, a cheap
Sonnet gate agent reads the agents' reports and wakes you only for a blocker, a reviewer conflict or an owner question.
