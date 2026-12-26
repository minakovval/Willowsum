# Token accounting

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-26

Read when you name an agent, merge with `mq.sh`, or run the daily metrics task. There is no lead session since
2026-12-19: PR threads and the daily scheduled task (05:23 Madrid) share its accounting duties.

The source of truth is `docs/metrics/token-report.jsonl`, committed in the daily metrics PR. The #180 tables are a view
of it and live in the **body** of #180, never in comments; no per-PR rows by hand, no snapshot comments. Formats and
details: [README](../../../../tools/token-report/README.md); tests `node --test 'tools/token-report/**/*.test.mjs'`.

1. **Name the agent with its PR** (every thread): `batch` reads PR, role, model and agentId from the session's
   `subagents/agent-*.meta.json`, the workflow journals and the brief. The description or workflow label carries
   `PR #N` (or `#N`, `fix:#N`), or the brief carries the scratchpad prefix `pr<N>-` or `Branch <name>`; an agent with
   none is not counted.
2. **After each merge** (every thread, automatic): `tools/lead/mq.sh` runs `pr-tokens.sh`, which runs `gh-facts` and
   `batch --prs "#N" --jsonl` on this thread's agents and posts the records as a comment «Облік токенів PR #N» with a
   ```` ```jsonl ```` block on the merged PR itself. Only the thread that ran the agents has their logs, so a thread
   that merges by other means runs `pr-tokens.sh N` itself.
   Project threads keep no logs on disk: their costs come from the session journal (item 3).
3. **Daily metrics PR** (the daily task, one PR a day, merged with `mq.sh`), for yesterday (UTC):
   - the «Облік токенів PR #N» comments of PRs merged that day → appended to `token-report.jsonl` (`journal-check
     --base origin/main` passes); a merged PR without a comment gets the warning «без запису» in the report;
   - then, for each session active that day, its `list_events` pages (limit 100, no `kinds`: only then the harness saves
     each page to a file; older pages by `before_id` = `first_id`), back to the first agent of the
     PRs merged that day, and ONE call with the files of all these sessions: `session-events <files> --since <day> --until <next day> --coordinator <id> --jsonl
     docs/metrics/token-report.jsonl`; exit 1 → report it, nothing is written. `research` records (`inSessions`:
     the money is already in the sessions) are appended by hand;
   - one «Сесії» row per thread and per coordinator session from `get_session` snapshots, in the #180 body:
     `append --body <file> --sessions --segment "гілка <назва>" | "координатор" [--start <snap> | --started <ISO>] --end
     <snap> --prs …` (key: segment and UTC day), then `gh api -X PATCH …/issues/180 -F body=@<file>` (`-F`, not `-f`);
   - owner day: `owner-gaps --jsonl docs/metrics/token-report.jsonl`; for a day without an `owner-session` record,
     `owner-day` / `owner-import` ([runbook](../../../../docs/ops/owner-cloud-sessions-daily.md)); `get_session` JSON only
     for Willowsum sessions; category «Вимоги» unless `--category <session-id>=<category>`;
   - on Mondays only (owner, 2026-12-20): `limit-snapshot` from the `owner-limit` issue into `limit-snapshots.jsonl`,
     and the forecast row that `batch --jsonl` writes into `forecast-journal.jsonl`;
   - the `main-check` journal line of the completeness check (АН-8), and a «Що зроблено:» comment on every open
     `main-check` issue (completeness and violations).
   `wakes` and `lead-day` read a lead transcript and are not run while there is no lead.

`subagent_tokens` in a completion notice is the agent's final context, not its spend; the spend is the `usage` of
every model call in the log.

**Note and body size**: one line, at most 120 characters in «PR» and 250 in «Сесії». When `append` or `batch` fails
because the body would exceed 55 000 characters: `archive --body <file> --out <archive.md>`, create the archive issue,
fill the link and PATCH the body.

