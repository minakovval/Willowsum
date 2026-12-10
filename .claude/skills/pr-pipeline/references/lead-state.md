# Lead state (detail)

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-10

Moved from `restarts.md` («Lead state») to keep the counted rules within their limit; `restarts.md` keeps the rule
(one place, the #179 body, at most 5 000 characters, current state only). Not counted. Read when you rewrite the body.

**Lead state**: one place — the **body** of #179, rewritten in full
each time (`gh api -X PATCH repos/{owner}/{repo}/issues/179 -F body=@<file>`); the state is never posted as a comment.
It holds the current state only, at most 5 000 characters, no «Злито ведучим N» sections: open PRs with
full heads and verdicts, running agents and their branches, owner questions, follow-ups, a queue of the next 7–10 plan rows checked for file overlap with open PRs and with
each other (SKILL.md §3), the import-day reminder
([process limits](../../../references/process-limits.md), «Security detail»), the date the segment started, the line
«Щотижневе рев'ю: останнє <дата>» and, after an owner decision that changes the environment, the line «env: <змінна>=<значення>»
(checked with `env`, not assumed). Rewrite it after every 3 merges, whenever an owner question changes and before
each long step. No handover table: the #179 body is enough.

**Contents list** is the list above; **floor of the context** (weekly review 57, proposal 16, owner 2026-12-10):
the body stays short (a state, never a log; the segment's own notes are rewritten, not appended), the owner switches
off the skills the lead does not use; the connectors the pipeline does not use (Gmail, Google Calendar, Google Drive, Google Sheets, Djinni) stay on because the owner needs them for other projects (owner 2026-12-10), and the lead tells the owner when per-project connector limits become possible (skills: those the lead does not call, the lead keeps the exact list in the #179 body), the compaction window
`CLAUDE_CODE_AUTO_COMPACT_WINDOW=230000` is not touched. Each −10 000 tokens of floor ≈ −7 % of a turn's cost.
