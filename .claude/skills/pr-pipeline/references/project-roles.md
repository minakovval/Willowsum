# Project roles

**Створено:** 2026-12-19 · **Оновлено:** 2026-12-23

Read when the pipeline is coordinated by a project, not by one lead session. Rules, reviews and quality gates are the
same as in [SKILL.md](../SKILL.md); only who coordinates changes. Exactly one owner of repo work at any time: the lead
until the boundary, then the project; a rollback is the reverse.

| Role | Does | Must not |
| --- | --- | --- |
| Lead (until the boundary) | the whole pipeline of SKILL.md; hands over in #179 | work after the boundary |
| Coordinator | keeps the queue (at most 7 PR threads at once), talks to the owner by cards, writes the daily summary, starts the threads; on every wake checks «2 hours with nothing merged while PRs wait» and acts on it; on 2026-12-26 09:00 Madrid brings the owner a card with the week's summary to decide migration stage 5 (keep the project mode or not) | write code; touch the repo while the lead still owns it |
| PR thread (one task or one release card, branch `claude/project-thread-<task>`) | author → reviews → one fix → confirmation (a light PR: only after «Changes requested») → merge (`tools/lead/mq.sh`) → report; the next PR of the same card | grow its context past the handover point below |
| «CI і синхронізація» thread | red CI outside PRs, branch syncs, clean-up | have a PR of its own |
| Daily scheduled task (05:23 Madrid, a new thread per run, Sonnet) | acts only on the lines of «Правила: що потребує дії» in the #1669 daily summary (the script checks the rules, [daily summary](../../../../docs/ops/daily-summary.md)), a «Що зроблено:» comment on every open `main-check` issue; cost accounting in #180, rewrites #179 (also «PR у роботі» when line S1 names merged or closed PRs), lists the O1 lead decisions weighted «гроші»/«дані» to the owner, writes the `<!-- owner-waits -->` block (one line «- thread title · з YYYY-MM-DD» per decision card waiting for the owner) into its #1669 comment for the dashboard, «Що потребує уваги» in #1669 with one line «Ціна злиття»: the day's cost per merged product PR and the share of process PRs; one PR a day moving the «Облік токенів PR» comments of merged PRs into `docs/metrics/token-report.jsonl` and the #180 body, merged with `mq.sh` | other PRs, set labels |

- **Handover**: a thread that runs many PRs re-reads its whole context on every step, so cost grows with context. A fresh
  thread starts at about 90 000 tokens; at about 140 000 (start + 50 000), when a card row is merged, or after 8 merged PRs (one thread per release part of 5–8 PRs; owner, 2026-12-20), the thread
  writes its state to project memory and #179 (open PRs, running agents, owner questions, next row) and the
  coordinator starts a fresh thread for the rest. Never hand over in the middle of a fix or a merge.
- **Models**: every Agent call names its `model` by [token economy](token-economy.md) item 1; `pr-author` defaults to
  Sonnet, so pass `opus` for the Opus column (server, sensitive, money); `pr-reviewer` has no default.
- **Confirmation without an agent**: before starting a confirmation agent after a fix, a thread runs
  `tools/pr-rules/patch-equal.mjs` as in [SKILL.md](../SKILL.md) step 5; `equal` and green CI → the thread confirms
  itself, and the PR body says so with the command output.
- **Agents at once**: the limit of the wave plan (`docs/plans/wave-N.md`) for the thread, the thread itself included;
  nobody counts agents across threads (owner, 2026-12-20).
- **Owner cards stay in their threads**: each thread asks the owner on its own card; nobody batches them into one
  numbered message (owner, 2026-12-20, [log](../../../../docs/decisions/log/2026-12-20-owner-lead-leftovers.md)).
- **Weekly review**: on Sonnet; its «Питання власнику» come as ready cards (question, 2–4 options, advice), and the
  coordinator posts them in the same day ([weekly review](../../../references/weekly-review.md)).
- **Subscription**: a thread subscribes to its own PR only while it waits for the merge, never to others. Every wake rewrites the cache after a pause, so a thread acts on the whole CI result, not on each check; it marks its PR ready only when the reviews are Ready, which starts the heavy tests; two or more Ready PRs are merged as a group (`tools/lead/batch.mjs`).
- **Process work** (owner, 2026-12-20): the coordinator owns it; until 2026-12-27 no new audit or rule threads, and process PRs stay within the 15 % daily budget of [token economy](token-economy.md).
- **Slots**: each thread container runs one thread alone, so it uses slot `k=1` (ports: [own ports](../../../references/own-ports.md)).
- **Language**: the owner-language Stop hook (`tools/lead-hooks/owner-language.mjs`) also checks the coordinator and the
  threads: a session on a `claude/project-thread-*` branch or titled `Willowsum · координатор …`, `Willowsum · гілка …`
  or `Willowsum · CI і синхронізація …`, besides any session that loaded `pr-pipeline`.
- **State** lives in issue #179: the queue, open owner questions, where things live. Rewrite it as in
  [lead state](lead-state.md); a new session reads only it. `mq.sh` adds each merged PR under «## Злито» itself, then
  posts the merged PRs' token records (per role and model, from this thread's agents) as a comment «Облік токенів PR #N» on each merged PR (never on #180)
  (`pr-tokens.sh`): only the thread that ran the agents has them.
- **Merges** go through `tools/lead/mq.sh` ([README](../../../../tools/lead/README.md)); set `CLAUDE_SESSION_URL` to the
  coordinating session's URL first.
- **Briefs** end with [brief tail](brief-tail.md).
