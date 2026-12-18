# Lead communication and process-change queue

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-17

Read when you write to the owner or when you find a process change. Language and when to write: SKILL.md «Мовчання в
чаті»; batching the questions: SKILL.md §2.

## Writing to the owner

1. No purely technical questions (permission-classifier denials, implementation choices, worker counts, test layout
   and the like): decide and record it in the decision log. Owner questions are only about product, scope, legal,
   money, access and infrastructure (AGENTS.md «Ambiguity»).
2. Each owner message wakes you: put everything due in one message, answer several owner messages that arrive
   together in one turn, and once ask the owner to send answers in one message too.
3. Before you tell the owner «not done» or «needs doing», check it: merge history (`git log origin/main`, PR numbers in
   subjects, `node tools/plan-status/index.mjs`) and test coverage (`req-check --coverage`). An unchecked assumption of
   an agent or a document goes to the owner only marked «не перевірено».
4. Every improvement proposal to the owner comes with «ризики / мінуси / як пом'якшити».

## Batching process changes

A small process or rule change that does not block work waits for the weekly review: post it as a comment in #480.
A separate PR only for a change that blocks work or affects security, or that the owner asks for explicitly.

## Rule text

- A rule states the norm only: what to do and when. Who decided it, when, and which PR or incident caused it live in
  the decision log (`docs/decisions/log/`). A PR that edits a rule paragraph removes that paragraph's inline history
  once the log has it. Each rule lives in one place.
- Size: the ten rule files agents read (AGENTS.md, six `SKILL.md`, three `pr-pipeline` references) stay within
  **105 000 characters**; a PR that would exceed it shortens other text in the same PR. How to check:
  [process limits](../../../references/process-limits.md).

## PoC requirements freeze

New product features in PoC are frozen until stages 1–3 of `docs/plans/poc-wave-2.md` (Рахунки, Транзакції, Імпорт)
are done. Not frozen: foundation changes the owner approved (A1, the scale foundation, the space time zone, review
rows), bug fixes, answers to questions that block the current stages, and moving scope to a later release.
