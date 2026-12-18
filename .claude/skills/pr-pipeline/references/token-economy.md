# Token economy (model choice and briefs)

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-17

Read when you choose a model for an agent or write a brief, after every merge, after a compaction, and when a lead
session starts or finishes.

1. **Model by role and risk.** Main model = Opus; lighter = Sonnet; the lead stays on Opus. Tiers:
   [merge rules](../../../references/merge-rules.md), «Review tiers».

   | Role | Sonnet | Opus | Fable |
   | --- | --- | --- | --- |
   | Author | tiers Функціональність (screens, components), Документи, Локальні інструменти; follow-up sweeps (rows R); flaky-test fixes; after the trial below every other PR except the Opus column | server PRs; sensitive features; a screen with money logic; finding the root cause of a flaky test | the design of A1 and the amendments to ADR-0002 and ADR-0015; wave planning (`plan-wave`) |
   | Fix (`fix-review-findings`) | every fix, `sensitive` PRs too: a fresh agent that applies the reviewers' ready patches; status checks | only after the Sonnet agent reports that it must deviate from a patch | — |
   | `review-pr`, first review | a PR **without** `sensitive` that is tests, docs, process, flaky tests, or a screen or UI component (the tiers Функціональність, Документи, Локальні інструменти) | every other PR that changes code, tools or workflows; a screen with money logic; a `.claude/`- or AGENTS.md-only PR that touches a security rule (hard rules, review procedures, approvals, secrets, sensitive paths) | — |
   | `security-review`, first review | only `sensitive:pipeline` | every other PR, `sensitive:money`, `permissions`, `auth`, `encryption`, `schema` included, by an agent other than the `review-pr` one; the limit exhausted → such a PR waits, never Sonnet; a diff that changes only test titles and/or requirement wording with no item added or removed: you check it mechanically (`security-review` §0) | — |
   | Confirmation (who: SKILL.md step 5) | the diff since the last reviewed head changes only tests, texts or a merge of `main` (`sensitive` PRs too) | the diff changes code | never |

   - **From 95 % of the weekly limit**: start no new tasks, `sensitive` ones included; a first security review waits for
     Opus unless the PR is `sensitive:pipeline` only.
   - **Fable**: short briefs that state the goal; compare its rows in #180 by the per-model split.
   - **Sonnet reviews**: a Sonnet confirmation that finds a change to code outside tests stops and hands back to you,
     and the confirmation goes to Opus; a Sonnet reviewer checks that no assertion was removed or weakened (the test
     diff against the head it last reviewed) and says so in its report; for a screen, the 1280 px screenshot is
     compared with the board (`screen-from-canvas` §6).
   - **Author trial**: the next 20 PRs go to Sonnet authors where the Opus column does not apply; compare them with
     Opus authors in #180 (tokens, second-round share), then Sonnet is the default author. Until then the table
     stands; when the trial ends, the Opus author column becomes «money, encryption, schema, a task over 5 SP; a
     screen with money logic; finding the root cause of a flaky test».
   - **Daily budget**: process PRs (PRC, CICD) are at most 15 % of a day's PRs until the PoC exit; urgent work
     (security, a blocking defect, a direct owner decision) is not counted, the rest waits for the next day or the
     weekly batch. Plan ≈ 1/6 of the weekly limit a day, spread evenly; when the day's share is spent no new PR
     starts, and a `security-review` is never moved to a cheaper model for that reason (the PR waits). Extra counting
     and trials draw on the same budget.
2. Reviewers rely on green CI for full suites: locally only the tests of the changed code (plus integration tests for
   database changes).
3. Never resume a reviewer; resume an implementing agent only while its context is under ≈ 100 k tokens; otherwise a
   fresh agent with the diff, the findings and the patch.

## Token accounting

[Token accounting](token-accounting.md) (read when you run it or name an agent).
