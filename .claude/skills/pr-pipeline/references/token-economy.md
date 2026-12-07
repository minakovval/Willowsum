# Token economy (model choice and briefs)

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-03

Read when you choose a model for an agent or write a brief, after every merge, after a compaction, and when a lead
session starts or finishes.

1. **Model by role and risk.** Main model = Opus; lighter = Sonnet; the lead stays on Opus. Tiers:
   [merge rules](../../../references/merge-rules.md), «Review tiers».

   | Role | Sonnet | Opus | Fable |
   | --- | --- | --- | --- |
   | Author | tiers Функціональність (screens, components), Документи, Локальні інструменти; follow-up sweeps (rows R); flaky-test fixes | server PRs; sensitive features; a screen with money logic; finding the root cause of a flaky test | the design of A1 and the amendments to ADR-0002 and ADR-0015; wave planning (`plan-wave`) |
   | Fix (`fix-review-findings`) | every fix, `sensitive` PRs too: a fresh agent that applies the reviewers' ready patches; status checks | only after the Sonnet agent reports that it must deviate from a patch | — |
   | `review-pr`, first review | a PR **without** `sensitive` that is tests, docs, process, flaky tests, or a screen or UI component (the tiers Функціональність, Документи, Локальні інструменти) | every other PR that changes code, tools or workflows; a screen with money logic; a `.claude/`- or AGENTS.md-only PR that touches a security rule (hard rules, review procedures, approvals, secrets, sensitive paths) | — |
   | `security-review`, first review | never; during a limit the PR waits for Opus | every PR, including `sensitive:permissions`, `auth` or `encryption`, by an agent other than the `review-pr` one; a diff that changes only test titles and/or requirement wording with no item added or removed: you check it mechanically (`security-review` §0 «Light confirmation») | — |
   | Confirmation (who: SKILL.md step 5) | the diff since the last reviewed head changes only tests, texts or a merge of `main` (`sensitive` PRs too) | the diff changes code | never |

   - **From 95 % of the weekly limit**: start no new tasks, `sensitive` ones included; a first security review waits for
     Opus (confirmations: the table above).
   - **Fable limits**: Fable draws on the subscription limit about twice as fast per token, with
     longer turns: short briefs that state the goal; compare its rows in #180 by the per-model split.
   - **Sonnet reviews, mandatory mitigations**: a Sonnet confirmation that finds a change to code outside tests
     stops and hands back to you, and the confirmation goes to Opus; a Sonnet reviewer checks that no assertion
     was removed or weakened (the test diff against the head it last reviewed) and says so in its report; for a
     screen, the 1280 px screenshot is compared with the board (`screen-from-canvas` §6).
   - Mutation testing: `security-review` §4.
   - Decisions behind the table: `docs/decisions/log/2026-11-20-owner-fable-usage.md`,
     `2026-11-20-owner-sonnet-reviews.md`, `2026-11-27-owner-process-review-35.md`, `2026-11-27-owner-rules-rewrite.md`, `2026-12-03-owner-process-review-55.md`, `2026-12-03-owner-combined-review-56.md`.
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

Mandatory, **one command a day** (owner, 2026-12-03: no `batch` after every compaction; it was one per segment
since 2026-11-27). The source of truth is `docs/metrics/token-report.jsonl` (А2, owner 2026-12-03): run `batch`
with `--jsonl docs/metrics/token-report.jsonl` and `lead-day <lead transcript> --date <day> --jsonl …`, commit in the
daily metrics PR. The #180 tables are a view of it and live in the **body** of #180, never in comments; no per-PR rows
by hand, no snapshot comments. Formats: `tools/token-report/README.md`, «JSONL-записи».

1. **No ledger** (owner approved review-56 proposal 3, 2026-12-03): `batch` reads PR, role, model and agentId from
   the session's `subagents/agent-*.meta.json`, the workflow journals `subagents/workflows/*/journal.jsonl` and the
   agent's brief. So that it finds the PR, **name the agent with it**: the description or workflow label carries
   `PR #N` (or `#N`, `fix:#N`), or the brief carries the scratchpad prefix `pr<N>-` or `Branch <name>` (resolved to
   its PR through `gh api`). An agent with none of these is warned about and not counted. **At a session start**
   save the `get_session` result (no `session_id`) to `keep/snap-<YYYY-MM-DD>.json`.
2. **Once a day, before the daily summary** (and at the end of a lead session; never after a compaction; while the
   logs exist) save `keep/snap-<YYYY-MM-DD>-end.json` and run once; the next day's `--start` is this file:
```bash
gh api repos/{owner}/{repo}/issues/180 --jq .body > keep/body180.md
node tools/token-report/index.mjs batch --lead <lead transcript.jsonl> --body keep/body180.md \
  --branches "#12=<branch>,…" [--types "#12=UI,…"] --start keep/snap-<start>.json --end keep/snap-<YYYY-MM-DD>-end.json \
  --segment "ведучий <YYYY-MM-DD>" [--prs <#a,#b>] [--note "<текст>"] [--dry-run]
gh api -X PATCH repos/{owner}/{repo}/issues/180 -F body=@keep/body180.md   # -F, not -f: -f erases the tables
```
   The agents are those in `<lead transcript without .jsonl>/subagents` (or `--subagents <dir>`) that started
   between the snapshots (or `--since/--until`); every run of their PRs counts. It adds a «PR» row for each such PR
   without one (the `usage` of every log, each `message.id` once per model; durations from the logs; CI from
   `--branches` or the resolved branch; type `код` unless `--types`; note `a:S r:O` + «моделі») and the «Сесії» row
   (cache read total = snapshot difference, agents = sum of the PR rows, the lead alone = `--lead`; output, USD).
   The PR row also has cache write and input; rounds = 2 when the PR has an `f` or `c` run. A missing log → the row
   with what exists, «журнал втрачено» and a warning; fix the row by hand or accept it. Check that the old rows and
   the new ones are in the body. **`--ledger <tsv>` stays an optional override** (a lead confirmation `c<TAB>L`, a
   round-2 reason, a wrong role or PR): its line replaces the meta entry of the same agentId. Details:
   [README](../../../../tools/token-report/README.md); tests `node --test 'tools/token-report/**/*.test.mjs'`.
3. **Lead wakes** (owner approved review-56 proposal 17, 2026-12-03), with the daily `batch`:
   `node tools/token-report/index.mjs wakes <lead transcript.jsonl> --since <ISO> [--until <ISO>]` prints one row
   per PR (lead turns by cause: agent report, workflow result, background command, GitHub event, merge, owner
   message, platform reminder; the average lead context per turn) and the total line, for the #180 comment of the
   day.

Numbers (#178): `subagent_tokens` in a completion notice is the agent's final context, not its spend; the spend is
the `usage` of every model call in the log. `get_session` → `usage` includes the agents; the lead's own share:
`session ~/.claude/projects/<dir>/<id>.jsonl [--since <ISO>]`, for the retrospective.

**Note and body size**: one line, at most 120 characters in «PR» and 250 in «Сесії». When the body would exceed
55 000 characters (GitHub allows 65 536), `batch` fails: `archive --body <file> --out <archive.md>` moves all
«PR» rows to `<archive.md>` and leaves «Архів рядків PR: <посилання>»; the lead creates the archive issue, fills
the link and PATCHes the body. The `pr` and `append` commands stay for a manual row.

**Analysis**: no weekly «Аналіз» note; the weekly review ([weekly review](../../../references/weekly-review.md))
   draws its conclusions from #180: which PR types cost most (sum and per PR, tokens and time) and the lead's share.

## Session retrospective

The weekly review does it ([weekly review](../../../references/weekly-review.md), item 6); the lead adds only the
«Сесії» row (`batch`, «Token accounting»: once a day, never at a compaction).
[Example](https://github.com/minakovval/Willowsum/issues/180#issuecomment-6877918729).
