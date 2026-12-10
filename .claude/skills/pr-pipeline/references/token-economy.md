# Token economy (model choice and briefs)

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-10

Read when you choose a model for an agent or write a brief, after every merge, after a compaction, and when a lead
session starts or finishes.

1. **Model by role and risk.** Main model = Opus; lighter = Sonnet; the lead stays on Opus. Tiers:
   [merge rules](../../../references/merge-rules.md), «Review tiers».

   | Role | Sonnet | Opus | Fable |
   | --- | --- | --- | --- |
   | Author | tiers Функціональність (screens, components), Документи, Локальні інструменти; follow-up sweeps (rows R); flaky-test fixes; after the trial below every other PR except the Opus column | server PRs; sensitive features; a screen with money logic; finding the root cause of a flaky test | the design of A1 and the amendments to ADR-0002 and ADR-0015; wave planning (`plan-wave`) |
   | Fix (`fix-review-findings`) | every fix, `sensitive` PRs too: a fresh agent that applies the reviewers' ready patches; status checks | only after the Sonnet agent reports that it must deviate from a patch | — |
   | `review-pr`, first review | a PR **without** `sensitive` that is tests, docs, process, flaky tests, or a screen or UI component (the tiers Функціональність, Документи, Локальні інструменти) | every other PR that changes code, tools or workflows; a screen with money logic; a `.claude/`- or AGENTS.md-only PR that touches a security rule (hard rules, review procedures, approvals, secrets, sensitive paths) | — |
   | `security-review`, first review | only `sensitive:pipeline` (owner, 2026-12-10, Q1 «б») | every other PR, `sensitive:money`, `permissions`, `auth`, `encryption`, `schema` included, by an agent other than the `review-pr` one; the limit exhausted → such a PR waits, never Sonnet; a diff that changes only test titles and/or requirement wording with no item added or removed: you check it mechanically (`security-review` §0 «Light confirmation») | — |
   | Confirmation (who: SKILL.md step 5) | the diff since the last reviewed head changes only tests, texts or a merge of `main` (`sensitive` PRs too) | the diff changes code | never |

   - **From 95 % of the weekly limit**: start no new tasks, `sensitive` ones included; a first security review waits for
     Opus unless the PR is `sensitive:pipeline` only (confirmations: the table above).
   - **Fable limits**: Fable draws on the subscription limit about twice as fast per token, with
     longer turns: short briefs that state the goal; compare its rows in #180 by the per-model split.
   - **Sonnet reviews, mandatory mitigations**: a Sonnet confirmation that finds a change to code outside tests
     stops and hands back to you, and the confirmation goes to Opus; a Sonnet reviewer checks that no assertion
     was removed or weakened (the test diff against the head it last reviewed) and says so in its report; for a
     screen, the 1280 px screenshot is compared with the board (`screen-from-canvas` §6).
   - **Author trial** (owner, «все як радиш», proposal 12 «б», 2026-12-10): the next 20 PRs go to Sonnet authors
     where the Opus column does not apply; the lead compares them with Opus authors in #180 (tokens, second-round
     share), then Sonnet is the default author. Until then the default stays as the table says, the Opus column included; when the trial ends, the Opus author column becomes «money, encryption, schema, a task over 5 SP; a screen with money logic; finding the root cause of a flaky test».
   - **Daily budget** (owner, 2026-12-10, Q2 «а»; the 1/6 share is the lead's reading of Q3, log `2026-12-10-lead-process-integration.md`): process PRs (PRC, CICD) are at most 15 % of a day's PRs until
     the PoC exit; urgent work (security, a blocking defect, a direct owner decision) is not counted, the rest waits
     for the next day or the weekly batch. Plan the week so that days do not collide: ≈ 1/6 of the weekly limit a
     day, work spread evenly; when the day's share is spent no new PR starts, and a `security-review` is never moved
     to a cheaper model for that reason (the PR waits). Extra counting and trials draw on the same budget.
   - Mutation testing: `security-review` §4.
   - Decisions behind the table: `docs/decisions/log/` (`grep -l Sonnet`; latest `2026-12-10-ui-base-card-and-weekly-review.md`).
2. A first review and every confirmation go to a fresh agent with a narrow brief (SKILL.md step 5). At most two
   rounds (AGENTS.md step 5).
3. Reviewers rely on green CI for full suites: locally only the tests of the changed code (plus integration tests
   for database changes).
4. Briefs point agents at exact files and sections instead of «read everything» and repeat nothing the agent's
   skill already says; agent types with short tool lists and the brief's contents: SKILL.md step 2; small PRs and
   splitting: AGENTS.md step 5, SKILL.md step 1.
5. Never resume a reviewer; resume an implementing agent only while its context is under ≈ 100 k tokens: every
   call of a resumed agent re-reads its whole context. Otherwise a fresh agent with the diff, the findings and
   the patch. Author hand-over: [`implement-requirement`](../../implement-requirement/SKILL.md).
6. Cost of rounds: one confirmation agent for both verdicts of a `sensitive` PR (SKILL.md step 5); no sync at
   all: [merge checklist](merge-checklist.md), «Sync only when needed».

## Token accounting

One `batch` and one `wakes` run a day, by the lead on its own transcripts (a scheduled session cannot see them); an
agent's description or label names its PR (`PR #N`) so `batch` finds it. Full rules, command and formats:
[token accounting](token-accounting.md) (read when you run it or name an agent).
