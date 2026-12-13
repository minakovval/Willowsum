# Token accounting and session retrospective

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-10

Moved without change from `token-economy.md` («Token accounting», «Session retrospective») to keep the counted rules
within their limit ([process limits](../../../references/process-limits.md), «Size of the rules»); not counted.
Read when you run the daily `batch`, name an agent, or write the «Сесії» row. The run itself is the lead's, on the
lead's own transcripts (owner decision 2026-12-10, [log](../../../../docs/decisions/log/2026-12-10-lead-process-integration.md)).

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
   **Owner day** (owner decision 2026-12-12, [log](../../../../docs/decisions/log/2026-12-12-owner-sessions-automation.md)): a daily
   scheduled task runs `owner-day` for the owner's cloud sessions and `owner-import` for the #180 comments
   ([runbook](../../../../docs/ops/owner-cloud-sessions-daily.md)); local sessions are counted by the `SessionEnd` hook. **The lead checks
   it before the daily summary:** `node tools/token-report/index.mjs owner-gaps --jsonl docs/metrics/token-report.jsonl` (exit 1 =
   a day since 2026-12-11 without an `owner-session` record); if yesterday has none, the lead runs the steps below itself. Unlike
   `batch`, `owner-day` / `owner-import` / `owner-gaps` are allowed after a compaction (they read no lead log and no snapshot).
   **Owner sessions** (not started by the lead or its agents): `owner-day` / `owner-import` and the owner's `SessionEnd` hook
   put them in #180 as a row «Сесії власника» of their own; the day's total is the «Сесії» row plus that row (owner share named
   apart): `tools/token-report/README.md`, «Сесії власника».
   The cost of an owner session and of the lead's day is split by step into categories (`split`, «Вимоги 60 %, Розробка 30 %, …»; lead coordination = «Ведучий»), mechanically, no model: `tools/token-report/README.md`, «Розподіл сесії за кроками».
   **Only Willowsum sessions** (owner decision 2026-12-11, [log](../../../../docs/decisions/log/2026-12-11-owner-sessions-scope-and-work-kind.md)):
   the lead saves `get_session` JSON only for cloud sessions whose title contains «willowsum» (any case), or whose source
   repository is `minakovval/Willowsum`, or that belong to the Willowsum project/group. The local hook is already scoped by this
   repository's `.claude/settings.json`. `owner-day --cloud` also skips a file in which a title, repository or project is visible
   and none of them matches. Owner sessions go to the category «Вимоги» unless `--category <session-id>=<category>` says otherwise.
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
