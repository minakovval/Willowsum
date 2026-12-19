# Project roles

**Створено:** 2026-12-19 · **Оновлено:** 2026-12-19

Read when the pipeline is coordinated by a project, not by one lead session. Rules, reviews and quality gates are the
same as in [SKILL.md](../SKILL.md); only who coordinates changes. Exactly one owner of repo work at any time: the lead
until the boundary, then the project; a rollback is the reverse.

| Role | Does | Must not |
| --- | --- | --- |
| Lead (until the boundary) | the whole pipeline of SKILL.md; hands over in #179 | work after the boundary |
| Coordinator | keeps the queue (at most 7 PR threads at once), talks to the owner by cards, writes the daily summary, starts the threads | write code; touch the repo while the lead still owns it |
| PR thread (one per PR, branch `claude/project-thread-<task>`) | author → reviews → one fix → confirmation → merge (`tools/lead/mq.sh`) → report | open a second PR; take a second task |
| «CI і синхронізація» thread | red CI outside PRs, branch syncs, clean-up, daily cost accounting | have a PR of its own |

- **Subscription**: a thread subscribes to its own PR only while it waits for the merge, never to others.
- **Slots**: each thread container runs one thread alone, so it uses slot `k=1` (ports: [own ports](../../../references/own-ports.md)).
- **Language**: the owner-language Stop hook (`tools/lead-hooks/owner-language.mjs`) also checks the coordinator and the
  threads: a session on a `claude/project-thread-*` branch or titled `Willowsum · координатор …`, `Willowsum · гілка …`
  or `Willowsum · CI і синхронізація …`, besides any session that loaded `pr-pipeline`. A session that called a project
  chat tool (`mcp__hearthbot__*`) counts too, since threads start outside the repo under titles of their own; there the
  hook checks what the turn's `post_message`, `edit_message` and `request_decision` sent, and asks to fix it with
  `edit_message`.
- **State** lives in issue #179: the queue, open owner questions, where things live. Rewrite it as in
  [lead state](lead-state.md); a new session reads only it.
- **Merges** go through `tools/lead/mq.sh` ([README](../../../../tools/lead/README.md)); set `CLAUDE_SESSION_URL` to the
  coordinating session's URL first.
- **Briefs** end with [brief tail](brief-tail.md).
