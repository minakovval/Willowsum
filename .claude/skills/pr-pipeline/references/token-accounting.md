# Token accounting

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-17

Read when you run the daily `batch`, name an agent, or write the «Сесії» row. The lead runs it on its own transcripts.

The source of truth is `docs/metrics/token-report.jsonl`: run `batch` with `--jsonl docs/metrics/token-report.jsonl`
and `lead-day <lead transcript> --date <day> --jsonl …`, commit in the daily metrics PR. The #180 tables are a view of
it and live in the **body** of #180, never in comments; no per-PR rows by hand, no snapshot comments. Formats and
details: [README](../../../../tools/token-report/README.md); tests `node --test 'tools/token-report/**/*.test.mjs'`.

1. **Name the agent with its PR**: `batch` reads PR, role, model and agentId from the session's
   `subagents/agent-*.meta.json`, the workflow journals and the brief. The description or workflow label carries
   `PR #N` (or `#N`, `fix:#N`), or the brief carries the scratchpad prefix `pr<N>-` or `Branch <name>`; an agent with
   none is not counted. **At a session start** save the `get_session` result (no `session_id`) to
   `keep/snap-<YYYY-MM-DD>.json`.
2. **Once a day, at the first chance after 03:17 UTC** (`batch` and `wakes`; also right after a compaction when the
   day's run is not done, and at the end of a session, while the logs exist) save `keep/snap-<YYYY-MM-DD>-end.json`
   and run once; the next day's `--start` is this file:
```bash
gh api repos/{owner}/{repo}/issues/180 --jq .body > keep/body180.md
node tools/token-report/index.mjs batch --lead <lead transcript.jsonl> --body keep/body180.md \
  --branches "#12=<branch>,…" [--types "#12=UI,…"] --start keep/snap-<start>.json --end keep/snap-<YYYY-MM-DD>-end.json \
  --segment "ведучий <YYYY-MM-DD>" [--prs <#a,#b>] [--note "<текст>"] [--dry-run]
gh api -X PATCH repos/{owner}/{repo}/issues/180 -F body=@keep/body180.md   # -F, not -f: -f erases the tables
```
   Check that the old rows and the new ones are in the body. A missing log → the row with what exists, «журнал
   втрачено» and a warning; fix the row by hand (`pr`, `append`) or accept it. `--ledger <tsv>` is an optional override (a lead
   confirmation `c<TAB>L`, a round-2 reason, a wrong role or PR).
   **Owner day**: a daily scheduled task runs `owner-day` for the owner's cloud sessions and `owner-import` for the
   #180 comments ([runbook](../../../../docs/ops/owner-cloud-sessions-daily.md)). Before the daily summary the lead
   runs `node tools/token-report/index.mjs owner-gaps --jsonl docs/metrics/token-report.jsonl` (exit 1 = a day without
   an `owner-session` record); if yesterday has none, the lead runs `owner-day` / `owner-import` itself. Save
   `get_session` JSON only for Willowsum cloud sessions (title contains «willowsum» in any case, source repository
   `minakovval/Willowsum`, or the Willowsum project/group). Owner sessions go to the category «Вимоги» unless
   `--category <session-id>=<category>` says otherwise.
3. **Lead wakes**, with the daily `batch`: `node tools/token-report/index.mjs wakes <lead transcript.jsonl> --since
   <ISO> [--until <ISO>]`, for the #180 comment of the day.

`subagent_tokens` in a completion notice is the agent's final context, not its spend; the spend is the `usage` of
every model call in the log.

**Note and body size**: one line, at most 120 characters in «PR» and 250 in «Сесії». When `batch` fails because the
body would exceed 55 000 characters: `archive --body <file> --out <archive.md>`, create the archive issue, fill the
link and PATCH the body.

**Session retrospective**: the weekly review does it ([weekly review](../../../references/weekly-review.md)); the lead
adds only the «Сесії» row.
