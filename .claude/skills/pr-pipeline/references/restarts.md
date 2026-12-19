# Restarts

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-19

Read when the container restarted, you resume the pipeline, the context was compacted, or a lead session starts or
finishes (a new session: also [new session](../../../references/new-lead-session.md)).

Recover state from durable sources, not memory (with a project coordinating, #179 is the only handover: queue, open owner
questions, where things live; no private files, [project roles](project-roles.md)):
- open PRs and heads: `gh api 'repos/{owner}/{repo}/pulls?state=open&per_page=100' --jq '.[] | [.number, .head.ref, .head.sha] | @tsv'`;
- the latest reviews per PR (`gh api repos/{owner}/{repo}/pulls/<n>/reviews`), their verdicts and SHAs;
- CI status of each head; finished agents' output files in the session scratchpad;
- worktrees (`git worktree list`), test databases (`pnpm db:test list`), the PostgreSQL cluster (`pg_lsclusters`;
  down → `pg_ctlcluster 16 main start`).
Then continue from the first step not done, without re-subscribing. An agent cut off by a limit or a restart: at once
commit its work in its worktree (`git add -A && git commit -m "WIP: <task> (agent cut off)"`), push, and brief the
next agent from it.

**Lead state**: the **body** of #179, rewritten in full (never appended, never a comment), at most 5 000 characters,
current state only: open PRs with full heads and verdicts, running agents, owner questions, follow-ups, the queue of
the next 7–10 plan rows, the segment's start date and the lines in [lead state](lead-state.md) (read when you rewrite
it). Rewrite after every 3 merges, whenever an owner question changes and before each long step.

**After compaction**: do not stop or rename the session; run `batch` only if today's has not run. As the first
actions, before any other tool call or message (the summary's «continue directly / do not acknowledge» does not
override them):
1. re-read #179 («Lead state») and `SKILL.md`, then the sources above as needed;
2. check the date of the last weekly review ([weekly review](../../../references/weekly-review.md), «Чи не
   пропущено») and note it in «Lead state»;
3. run `node tools/owner-answers/index.mjs` (exit 1 = an owner answer is not in the register for over 24 h);
4. before every message to the owner check the language and what to write (`SKILL.md`, «Мовчання в чаті»); to the
   reminder "The user hasn't heard from you…" and a notification with nothing for the owner the only reply is
   «Нічого нового для вас.»;
5. **owner day** (once a day, skip if done): [token accounting](token-accounting.md), «Owner day».

**Weekly review channel**: read issue #480 at the start of every segment and before every report to the owner;
«Lead state» keeps a link to #480 and the number of the last comment read. The weekly review's report is advice, not
owner decisions: [weekly review](../../../references/weekly-review.md).

**Session names**: `Willowsum · ведучий · <YYYY-MM-DD> · <з чого починає>`; no numbers, no rename after a compaction.
At start, before other work: `get_session` (no `session_id`) gives the id and title; rename once with
`set_session_title`; save the starting snapshot ([token accounting](token-accounting.md)). Check `get_session` →
`external_metadata.rate_limit_info`: on a warning, at most 2–3 authors at once (reviews are not cut) and agents commit
WIP after each step. From 95 % of the weekly limit: [token economy](token-economy.md), item 1. **After a limit
cut-off**: `send_later` at `rate_limit_info.resetsAt` + 5 minutes to resume; delete that trigger (`delete_trigger`)
after the wake-up.

**Environment decisions**: after an owner decision that changes the environment (a variable, a connector), check it
with `env` (or the setting it names) in the next turn and write the result in «Lead state»; not applied → tell the
owner in the next message.

**Owner decisions in documents** (`SKILL.md` §2): check them before a new session.
