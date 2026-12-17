# Restarts

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-10

Read when the container restarted, you resume the pipeline, the context was compacted, or a lead session starts or
finishes (a new session: also [new session](../../../references/new-lead-session.md)).

The container can restart and agents' context is lost. Recover state from durable sources, not memory:
- open PRs and their heads: `gh api 'repos/{owner}/{repo}/pulls?state=open&per_page=100' --jq '.[] | [.number, .head.ref, .head.sha] | @tsv'` (GraphQL, so `gh pr list`, is blocked in cloud sessions);
- the latest reviews per PR (`gh api repos/{owner}/{repo}/pulls/<n>/reviews`), their verdicts and SHAs;
- CI status of each head; finished agents' output files in the session scratchpad;
- worktrees (`git worktree list`) and test databases (`pnpm db:test list`); the PostgreSQL cluster
  (`pg_lsclusters`; down → `pg_ctlcluster 16 main start`: the setup script does not run when a container restarts).
Then continue from the first step that is not done (no re-subscribing: SKILL.md step 3). An agent cut off by a limit or a restart: save its uncommitted work at once with a WIP
commit on its branch (in its worktree: `git add -A && git commit -m "WIP: <task> (agent cut off)"`, then push),
and brief the next agent from it.

**Lead state**: one place — the **body** of #179, rewritten in full (never appended, never a comment), at most
5 000 characters, current state only: open PRs with full heads and verdicts, running agents, owner questions,
follow-ups, the queue of the next 7–10 plan rows, the segment's start date and the lines of the list in
[lead state](lead-state.md) (read when you rewrite it). Rewrite after every 3 merges, whenever an owner question
changes and before each long step. The lead's connectors and skills it does not use stay off (owner setting; the
compaction window is not touched).

**After compaction**: the platform compacts the context automatically at the window
`CLAUDE_CODE_AUTO_COMPACT_WINDOW=230000` (set by the owner; the one place for this number); the lead does not stop
the session, does not rename it and runs no `batch` (it runs once a day, owner 2026-12-03; [token
economy](token-economy.md), «Token accounting»). The `SessionStart` hook (`.claude/settings.json`, matcher
`compact`) reminds the agent; the lead then, in the same session, as the first actions before any other tool call or
message (the compaction summary's «continue directly / do not acknowledge» does not override them):
1. re-reads #179 («Lead state») and `SKILL.md`, then the sources above as needed;
2. checks the date of the last weekly review ([weekly review](../../../references/weekly-review.md), «Чи не
   пропущено») and notes it in «Lead state»;
3. runs `node tools/owner-answers/index.mjs` (daily; exit 1 = an owner answer is not in the register for over 24 h);
4. **before every message to the owner** checks the language and what to write (`SKILL.md`, «Мовчання в чаті»); for
   the reminder "The user hasn't heard from you…" and a notification with nothing for the owner, the only reply is
   «Нічого нового для вас.» ([lead-communication.md](lead-communication.md): when you write a proposal or a question);
5. **owner day** (once a day, skip if done): `node tools/token-report/index.mjs owner-gaps --jsonl docs/metrics/token-report.jsonl`;
   a gap for yesterday → run `owner-day` / `owner-import` ([token accounting](token-accounting.md), «Owner day»). Like `batch`, it runs after a
   compaction when today's is not done; a daily scheduled task normally does it, the lead only when the day has no record.

**Weekly review channel.** Issue #480 is the weekly review's channel; the lead reads it at the start of
every segment and before every report to the owner. «Lead state» (#179) keeps a link to #480 and the number of the
last comment read.
Once a week a scheduled task runs the combined review (process and external) in a new session on Fable; its report
is advice, not owner decisions. What the lead does with it: [weekly review](../../../references/weekly-review.md).

**Reviewer patches**: rule in `review-pr` §7.

**Session names**: a new lead session is `Willowsum · ведучий · <YYYY-MM-DD> · <з чого починає>`; no numbers, and no
rename after a compaction. At start, before other work: `get_session` (no `session_id`) gives the id and title; rename
with `set_session_title` once; save the starting snapshot to a file ([token accounting](token-accounting.md)). Check `get_session` → `external_metadata.rate_limit_info`: on a warning, at most 2–3 authors at once (reviews
are not cut), and agents commit WIP after each step (SKILL.md step 2). From 95 % of the weekly limit: [token economy](token-economy.md), item 1. **After a limit
cut-off**: `send_later` at `rate_limit_info.resetsAt` + 5 minutes to resume; delete that
scheduled task (`delete_trigger`) after the wake-up.

**Environment decisions**: after an owner decision that changes the environment (a variable, a connector), check it
with `env` (or the setting it names) in the next turn and write the result in «Lead state»; not applied → tell the
owner in the next message.

**Owner decisions in documents**: SKILL.md §2; check them before a new session.
