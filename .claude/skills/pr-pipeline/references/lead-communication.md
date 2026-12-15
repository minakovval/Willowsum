# Lead communication and process-change queue

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-04

Read when you write to the owner or when you find a process change.

## Writing to the owner

1. Language: SKILL.md «Мовчання в чаті» («Лише українською…»); the `Stop` hook `tools/lead-hooks/owner-language.mjs` checks it.
2. When to write and when to stay silent: SKILL.md «Мовчання в чаті»; batching the questions: SKILL.md §2.
3. No purely technical questions (permission-classifier denials, implementation choices, worker counts, test
   layout and the like): decide and record it in the decision log. Owner questions are only about product, scope,
   legal, money, access and infrastructure (AGENTS.md «Ambiguity»).
4. Each owner message wakes you (≈ 0,84 M tokens): put everything due in one message, answer several owner
   messages that arrive together in one turn, and once ask the owner to send answers in one message too.
5. Before you tell the owner «not done» or «needs doing», check it: merge history (`git log origin/main`, PR numbers in
   subjects, `node tools/plan-status/index.mjs`) and test coverage (`req-check --coverage`). An assumption of an agent or a
   document that you did not check goes to the owner only marked «не перевірено».
6. Every improvement proposal to the owner — in a retrospective or anywhere you propose to change the process or a
   decision — comes at once with «ризики / мінуси / як пом'якшити».

## Batching process changes

A small process or rule change that does not block work waits for the weekly review: the lead posts it as a comment
in #480, and the review takes it up with the rest. A separate PR is only for a change that blocks work or affects
security, or that the owner asks for explicitly.

## Rule text

- A rule states the norm only: what to do and when. Who decided it, when, and which PR or incident caused it live
  in the decision log (`docs/decisions/log/`). A PR that edits a rule paragraph removes that paragraph's inline
  history («owner, date», issue and PR numbers, quotes) once the log has it. Each rule lives in one place.
- Size: the ten rule files agents read (AGENTS.md, six `SKILL.md`, three `pr-pipeline` references) stay within **105 000 characters**;
  a PR that would exceed it shortens other text in the same PR. How to check and apply: [process limits](../../../references/process-limits.md).

## PoC requirements freeze

Moved out of SKILL.md §2 without change (size limit of the counted rules).

**PoC requirements freeze**: new product features in PoC are frozen until stages 1–3 of `docs/plans/poc-wave-2.md`
(Рахунки, Транзакції, Імпорт) are done. Not covered by the freeze: changes to the foundation the owner approved —
A1, the scale foundation, the space time zone and review rows. Bug fixes, answers to questions that block the
current stages and moving scope to a later release are allowed. Decision-log files go as a separate commit in the PR the decision concerns, or, when that PR is merged, in the next PR under
review (owner, 2026-12-12, [log](../../../../docs/decisions/log/2026-12-12-decision-log-in-pr.md)); there are no separate decision-log PRs. Requirement
clean-ups stay as they are: one docs PR a day, opened at the end of that day. A decision a running code PR needs goes at once
([merge checklist](merge-checklist.md), «Order»).
