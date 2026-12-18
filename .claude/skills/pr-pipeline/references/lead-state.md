# Lead state (detail)

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-17

Read when you rewrite the body of #179. The rule itself: [restarts](restarts.md), «Lead state».

Rewrite: `gh api -X PATCH repos/{owner}/{repo}/issues/179 -F body=@<file>`. No «Злито ведучим N» sections, no
handover table, a state, never a log (the segment's notes are rewritten, not appended). Besides the list in
`restarts.md` it holds: the queue checked for file overlap with open PRs and with each other (SKILL.md §3), the
import-day reminder ([process limits](../../../references/process-limits.md), «Security detail»), the line «Щотижневе
рев'ю: останнє <дата>», after an owner decision that changes the environment the line «env: <змінна>=<значення>»
(checked with `env`, not assumed), and the exact list of skills the lead does not call.

**Floor of the context**: the owner switches off the skills the lead does not use; the connectors the pipeline does
not use (Gmail, Google Calendar, Google Drive, Google Sheets, Djinni) stay on, and the lead tells the owner when
per-project connector limits become possible. The compaction window `CLAUDE_CODE_AUTO_COMPACT_WINDOW=230000` is not
touched.
