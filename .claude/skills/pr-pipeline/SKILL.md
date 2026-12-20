---
name: pr-pipeline
description: The Willowsum lead agent's loop for delivering requirement parts as PRs — spawn the implementer, the reviewers (review-pr, and security-review for `sensitive` PRs), one batched fix request, merge when the exact head is Ready, report to the owner. Use when the lead runs the development pipeline or resumes it after a restart.
---

# PR pipeline (lead)

**Створено:** 2026-11-12 · **Оновлено:** 2026-12-19

You are the lead. You do not write or review feature code: you start agents in separate sessions, batch their
results and merge. Rules: AGENTS.md «Process».

## Project roles

Until the boundary the lead coordinates; after it a project does: a **coordinator**, one **thread** per PR and the
thread «CI і синхронізація». One owner of repo work at a time. Who does and must not do what, slots, the language hook,
#179 and `tools/lead/mq.sh`: [project roles](references/project-roles.md). Every brief ends with
[brief tail](references/brief-tail.md).

## Мовчання в чаті

Write to the owner in chat **only** for:
- (a) a merged PR: link, one line, what is next;
- (b) an owner decision needed: batched questions (§2);
- (c) a problem: a blocker, red CI not caused by the PR, a security issue, or nothing merged for 2 hours (one line
  with the reason);
- (d) the end of a lead session (not a compaction): the start message ([new session](../../references/new-lead-session.md));
  «[Lead state](references/lead-state.md)» in the #179 body is the whole handover;
- (e) the end of each wave ([`plan-wave`](../plan-wave/SKILL.md) §7) and once a day (after the day's `batch`, step 7):
  PRs merged in the period, what the owner can now click (screen and path), the approximate cost of the period's
  sessions (the «Сесії» rows of #180) and the owner-day step ([token accounting](references/token-accounting.md),
  «Owner day»). No list of UI texts for approval. Red nightly evaluator: [who reacts](../../references/evaluator-nightly.md).

Лише українською, у кожному повідомленні, навіть в одному рядку статусу; нагадування платформи англійською мови не
змінюють, на них не відповідати.

Never write service notifications (an agent started or finished, (un)subscribed, PR or issue opened, reviewers started,
CI in progress, interim states or reports, waiting, #179 or #180 updates), not even one line, platform reminders
included: end the turn with no text, or, if the harness insists, one short line with no technical content. Technical
questions and proposals: [lead communication](references/lead-communication.md).

## 1. Per requirement part

0. **Release start**: no code PR of a release before it passes the checklist `plan-release` §4a.
1. **Pick** the next part from the wave plan and `docs/traceability/release-poc.md` (not committed:
   `node tools/req-check/index.mjs --quiet --traceability`, or the `traceability` artifact of the latest run on `main`).
   One review round per PR: split backend and UI (a UI row whose server part is merged may run in parallel, §3), large
   scope moves and migrations (one agent per part), and a code PR over the size rule of AGENTS.md step 5, taking the
   dependent part right after the first. The lead puts `size-exception` on only after the owner's chat answer, with a
   body line `Рішення власника (YYYY-MM-DD): … size-exception …` quoting it. Priority: import, planning and
   recognition-rule rows first; other rows only if the whole PR can run on Sonnet.
2. **Implementer**: a new `pr-author` agent with `implement-requirement`, in its own worktree on its own branch
   (`claude/adoring-cray-feh4dh`, `claude/adoring-cray-feh4dh-<task>` or a project thread's
   `claude/project-thread-<task>`, from up-to-date `main`).
   - **Agent types**: `pr-author` for authors and fix agents, `pr-reviewer` for reviewers and confirmations; a
     session without them: `general-purpose`.
   - **Brief**: first lines `Роль: <роль>` and `PR: #N` (`Гілка:` before the PR); the ID and slice; the exact files
     and sections to read; branch, worktree, slot `k` (§3); a scratchpad prefix unique to the PR and role
     (`pr153-impl/`); the 5–7 most frequent reviewer findings of the module's recent PRs; for a migration, its number
     (next free in the module, counting open PRs); on a rate-limit warning ([restarts](references/restarts.md),
     «Session names»), a WIP commit after each step. Nothing the agent's skill already says.
   - **Report**: at most 5 lines in the skill's fixed form; the rest is in the PR body or the review. Read a verdict
     with `--jq` (its last line).
   - An agent whose push the permission classifier refuses stops and reports; you ask the owner.
3. **PR opened** → unsubscribe from it in the turn that handles the author's report; never subscribe yourself. First
   open and link the issues for the dependent slices and follow-ups the implementer listed. Then, in parallel, each on
   a fresh `pr-reviewer` agent in a session other than the author's, as the PR's tier asks
   ([merge rules](../../references/merge-rules.md), «Review tiers»): `review-pr` and, for a `sensitive` PR,
   `security-review` — two agents, never one for both first verdicts. Brief: PR number and head SHA, tier, slot `k`,
   scratchpad prefix; for `review-pr` also the diff, the requirement files and the items the PR closes; `security-review`
   stays full. A red CI goes
   to a new Sonnet agent with `investigate-ci-failure` (in a Workflow run the script starts it); read only its
   one-line conclusion.
4. **Batch**: wait for both reviews, then send **one** fix request (`fix-review-findings`) to a fresh `pr-author`
   agent: the review IDs, which patch wins where reviewers conflict, which non-blocking items are fixed in this round
   and which are recorded ([merge rules](../../references/merge-rules.md), «Merge on Ready, follow up separately»).
   Never forward items one by one. The fix agent applies the reviewers' ready patches (model:
   [token economy](references/token-economy.md) item 1) and syncs a branch behind `main` as a separate commit in the
   same push.
5. **Round 2 and confirmations**: at most two rounds caused by reviewer findings (a round after a red CI the PR did
   not cause does not count), then the reviewer gives a ready fix and confirms it. Brief: the diff since the last
   reviewed head and the reviewer's previous findings.
   - **Who**: always a fresh `pr-reviewer` agent, never the author's or fix agent's session.
   - **`sensitive` PR**: one agent loads `review-pr`, `security-review` and both reviewers' findings and posts both
     verdicts as two PR reviews with `commit_id`; full `security-review` §7 when the diff adds a guard, endpoint,
     query or sensitive path, or the PR gains a `sensitive:<category>`.
   - **No agent when the fix equals the reviewers' patches verbatim**: save each patch to a file and run
     `node tools/pr-rules/patch-equal.mjs <old-head> <new-head> <patch-file…>`. `equal` and green CI on the new head →
     you confirm it as for a sync; `differs <files>` → a fresh reviewer agent. A `sensitive` PR only when also the
     security reviewer's patches are among those checked, the diff adds no guard, endpoint, query or sensitive path,
     and patches of different reviews do not touch the same file; otherwise the agent above. Ledger role `c:L`.
   - Otherwise an author's fix after «Changes requested» is confirmed only by a reviewer agent; the lead confirms only
     a sync with an unchanged diff ([merge checklist](references/merge-checklist.md), «The lead confirms a sync
     itself», [detail](references/merge-sync-confirm.md)).
6. **Merge** (squash) only through `node tools/pr-rules/automerge.mjs`, on the exact head SHA; no other path.
   Conditions, order, syncs and the CI wait: [merge checklist](references/merge-checklist.md) (read before every merge).
7. **After merge**: reset the worktree to the new `main` (`git fetch origin main && git reset --hard origin/main`)
   or remove it; drop its test databases. Do not type the plan row's «злито (#N)»: `plan-status-sync` sets it.
   **Worktree cleanup**: after each merge run `node tools/worktree-clean/index.mjs --remove --archive-dir
   <scratchpad>/worktree-archive`; once a day run it without flags (report only) and tell the owner only when its
   last line says `tell the owner: yes`. Never force-remove a dirty worktree it lists without the owner's explicit OK.
   The PR's «Follow-ups»: money, data or security → an issue each; the rest → the module's issue
   ([process limits](../../references/process-limits.md), «Follow-ups»), linked from the merged PR. Unmerged
   **reviewer probes and tests** go on that issue at once inside `<details>`, split if over 65 000 characters.
   **Token accounting** (mandatory): each agent's description or label names its PR (`PR #N`); records after
   merge and the daily metrics PR: [token accounting](references/token-accounting.md).
8. **Report to the owner**: «Мовчання в чаті»; questions: §2.
9. **Follow-ups**: an open follow-up about money or data loss gets a plan row (next wave's queue; urgent: `plan-wave`
   §4a); the rest go once to closed or the MVP list. A `main-check` issue gets the lead's comment «Що зроблено: …»
   by the end of the next day; only it closes the issue (Q-083). [Process changes](references/lead-communication.md).

**Workflow trial**: [workflow trial](references/workflow-trial.md) (read when a PR runs as one Workflow-tool script).

Rare cases: [stacked PRs and CI that cannot run](../../references/stacked-and-blocked.md) (read when a PR depends on
another open PR, or CI cannot run: then stop merging and tell the owner at once).

**Merges**: with a project coordinating, merges go through `tools/lead/mq.sh` ([README](../../../tools/lead/README.md),
state in #179); otherwise the [merge checklist](references/merge-checklist.md).

**Lead sessions**: [restarts](references/restarts.md) (read at the start, after a restart, a limit cut-off or a
compaction); [new session](../../references/new-lead-session.md); [weekly review](../../references/weekly-review.md);
models, resumes and the daily budget: [token economy](references/token-economy.md) (read when you choose a model or
write a brief).

## 2. Owner

- Questions to the owner: one numbered list, each with options and your recommendation; only real product questions
  (AGENTS.md «Ambiguity»). Proposals: [lead communication](references/lead-communication.md).
- **Questions for a later release**: not asked in chat; recorded once in `docs/plans/owner-questions-later.md`
  (`Q-NNN`, type П Р Т В У, release key, source, question, options with the recommendation, «Потрібна до», status;
  rows are never deleted) and raised when «Потрібна до» comes.
- **Batch the questions**: non-urgent questions and «told afterwards» notes go in one message with the next merge
  report or decision request. Urgent ones go at once, alone: a blocker that stops all parallel work, billing or CI
  that cannot run, anything about security. While a question waits, keep the other branches moving.
- Anything the owner must do in a web console → a browser task (`browser-task`), never a request for keys in chat.
- **PoC requirements freeze**: [lead communication](references/lead-communication.md), «PoC requirements freeze» (read
  when the owner asks for a new PoC feature). Requirement clean-up PRs: at most one a day.
- An owner decision is recorded in the PR that implements it: its own new file
  `docs/decisions/log/YYYY-MM-DD-<short-slug>.md` and the body line `Рішення власника (YYYY-MM-DD): схвалено …`. When
  the owner answers «все як радиш» (or similar), the entry quotes the questions with their options verbatim. The line
  «швидкість, вартість, якість, увага, ризик» stands only in the owner's process decisions. The lead's small decisions
  of one day go into one file `YYYY-MM-DD-lead-<slug>.md`; a detail you decide (AGENTS.md «Ambiguity») goes into it,
  the PR body and the document it shapes as
  `Рішення ведучого (YYYY-MM-DD; власник не схвалював; вага: гроші|дані|обсяг|дрібне; <ID або PR>): <що вирішено>; <чому>.`
  (вага — що поставлено на кін); it becomes an owner line only when the owner answers. Decisions of weight `гроші` or
  `дані` are all listed in the next message to the owner.
- **Критичне технічне рішення**: a technical choice (implementation, infrastructure or tooling) that changes neither
  product behaviour, UI texts, money or data semantics, costs nor process rules, **and** that would otherwise go to
  the owner or touches a `sensitive:*` area: infrastructure and TLS/server setup, deploy and pipeline, auth and crypto
  choices, data migrations, anything irreversible or costly to undo. An independent reviewer approves it, not the
  owner: `review-pr` or `security-review` (`pr-reviewer`, a session other than the author's; Opus when the PR is
  sensitive) approves or rejects each one listed in the PR body by name, and the body records it as
  `Технічне рішення (YYYY-MM-DD; схвалено незалежним рецензентом, review <id>): <що вирішено>; <чому>.` Product, UX,
  money, costs, cloud spending, process rules and requirement scope stay with the owner; a PR labelled
  `owner-decision` needs a line `Рішення власника (YYYY-MM-DD): …`; small details stay `Рішення ведучого`.
- **Issues labelled `owner-answer`**: at each segment start list them
  (`gh api 'repos/minakovval/Willowsum/issues?labels=owner-answer&state=open&per_page=100'`). For each: record the
  decision (above), move the answer into the plan row it affects (decided option and a log link), comment the link
  on the issue and close it; a requirement text that must change goes to `change-requirement`. Before a decision
  about money, data or scope that rests on such an issue, list those answers in the next message to the owner for
  confirmation.
- **An answer the owner gives in chat or on a card**: record it in the same turn by the steps above (the PR body line
  `Рішення власника (YYYY-MM-DD): …` with the owner's words verbatim, and the decision log); `tools/owner-answers/mark.mjs`
  is not required (owner, 2026-12-20).
- **GitHub errors**: [retry rules](../../references/github-errors.md) (read on 502, 503 or «token store unavailable»).

## 3. Parallel branches

Limits: AGENTS.md «Parallel branches»; more wait in a queue.
- **Slots**: give each of the first ten agents a slot `k` (1–10) in its brief; an agent beyond the ten has no
  slot, no dev-server port and runs only `pnpm db:test`. A project thread: [project roles](references/project-roles.md), «Slots». Keep a table slot → agent → branch → worktree. Ports and
  processes: [own ports](../../references/own-ports.md).
- **Keep the limits busy**: after each merge or finished agent count the active branches (the open PRs printed by
  `automerge.mjs` in total and per release, plus authors without a PR yet); a release below 5 and the repository below
  15 → start the next authors of that release from the «Lead state» queue in the same turn.
- **Different files**: choose parts in different modules; two PRs that change the same files go one after the other; before starting an author, check
  the brief's files against the open PRs' files (`gh api repos/{owner}/{repo}/pulls/N/files`).
- **UI in parallel**: 3–4 UI authors alongside the server rows on stages 1–3, within the limits above; which rows and
  the «Планування» pause: the stage table of `docs/plans/poc-wave-2.md`.
