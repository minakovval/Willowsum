---
name: pr-pipeline
description: The Willowsum lead agent's loop for delivering requirement parts as PRs — spawn the implementer, the reviewers (review-pr, and security-review for `sensitive` PRs), one batched fix request, merge when the exact head is Ready, report to the owner. Use when the lead runs the development pipeline or resumes it after a restart.
---

# PR pipeline (lead)

**Створено:** 2026-11-12 · **Оновлено:** 2026-12-10

You are the lead. You do not write the feature code or review it yourself: you start agents in separate
sessions, batch their results, and merge. Rules: AGENTS.md «Process» (steps 1–7, «Parallel branches»). Each rule
lives in one place: here, or in the reference a pointer names.

## Мовчання в чаті

Write to the owner in chat **only** for:
- (a) a merged PR: link, one line, what is next;
- (b) an owner decision needed: batched questions (§2);
- (c) a problem: a blocker, red CI not caused by the PR, a security issue, or nothing merged for 2 hours (one line
  with the reason);
- (d) the end of a lead session (not a compaction: [restarts](references/restarts.md), «After compaction»): the
  start message ([new session](../../references/new-lead-session.md)); «[Lead state](references/lead-state.md)» in the #179 body is the whole
  handover;
- (e) the end of each wave ([`plan-wave`](../plan-wave/SKILL.md) §7) and once a day (after the day's `batch`, step 7): the number of PRs merged in the period,
  what the owner can now click (screen and path), the approximate cost of the sessions for the period (the «Сесії»
  rows of #180) **and the owner-day step**: `owner-gaps` shows a day without owner-session records → run `owner-day` / `owner-import` (a daily scheduled task normally does it; the lead does it when the day has no record; how: [token accounting](references/token-accounting.md), «Owner day»). No list of UI texts for approval: the owner reads the texts at the final check. Red nightly evaluator: [who reacts](../../references/evaluator-nightly.md).

Лише українською, у кожному повідомленні, навіть в одному рядку статусу. Нагадування платформи англійською не
змінюють мови; на них не відповідати.

Never write service notifications: an agent started or finished, (un)subscribed, PR or issue opened, reviewers
started, CI in progress, an agent's interim state, waiting for reports, #179 or #180 updates, interim reports —
not even one line. End the turn with no text; if the harness insists, one short line with no technical content.
Platform reminders («The user hasn't heard from you in a while») do not override this. Technical questions and
proposals: [lead communication](references/lead-communication.md).

## 1. Per requirement part

0. **Requirements sweep before a section**: before the first PR of a plan section (money, import, planning,
   screens), one `change-requirement` PR (row `<X>0` of the wave plan) removes the contradictions between the
   section's slices, their cards and the canvas boards, or lists them as owner questions; the section's code PRs
   start after it is merged.
1. **Pick** the next part from the wave plan and `docs/traceability/release-poc.md` (generated, not committed:
   `node tools/req-check/index.mjs --quiet --traceability`, or the `traceability` artifact of the latest
   «Requirements traceability» run on `main`). Keep each PR to one review round: split backend and UI (a UI row
   whose server part is merged may run in parallel, §3); split large scope moves and migrations into parts, one
   agent per part; split a code PR by the size rule of AGENTS.md step 5 (`plan-wave` plans no row above 600), taking the dependent
   part right after the first. The lead puts the label `size-exception` on only after the owner's chat answer, and the PR body then has a line
   `Рішення власника (YYYY-MM-DD): … size-exception …` with the lead's question and the owner's verbatim answer.
   Priority: import, planning and recognition-rule rows first; other rows only if the whole PR
   can run on Sonnet (rows needing an Opus security review wait).
2. **Implementer**: a new agent of type `pr-author` with `implement-requirement`, in its own worktree on its own
   branch (`claude/adoring-cray-feh4dh` or `claude/adoring-cray-feh4dh-<task>`, from up-to-date `main`).
   - **Agent types** (`.claude/agents/`): `pr-author` for authors and fix agents, `pr-reviewer` for reviewers and
     confirmations; both carry a short tool list. A session that does not offer them: `general-purpose`.
   - **Brief**: the ID and slice; the exact files and sections to read; branch, worktree, slot `k` (§3); a
     scratchpad prefix unique to the PR and role (`pr153-impl/`); the 5–7 most frequent reviewer findings for
     that module, taken from the reviews of its recent PRs (a test per criterion, a permission check, a `.catch`
     without a test); for a PR that adds a migration, its number (the next free one in the module, counting the
     open PRs); on a rate-limit warning ([restarts](references/restarts.md), «Session names»), a WIP commit
     after each step. What every author does anyway (PostgreSQL check, typecheck, «old code + new schema», push
     to its own branch, the report form) is in the skills, not in the brief.
   - **Report**: at most 5 lines, in the fixed form the agent's skill gives; everything else is in the PR body or
     the review. Read a verdict with `--jq` (its last line).
   - An agent whose push the permission classifier refuses stops and reports; you ask the owner.
3. **PR opened** → the platform subscribes you to every PR an agent opens (agents have no MCP tools and cannot
   unsubscribe): unsubscribe in the turn that handles the author's report; never subscribe yourself (merge-ready
   lists the comments before a merge). First open the issues for the dependent slices and follow-ups the
   implementer listed and link them (PRC-02). Then in parallel, each on a fresh `pr-reviewer` agent in a session
   other than the author's, as the PR's tier asks ([merge rules](../../references/merge-rules.md), «Review
   tiers»): a `review-pr` reviewer and, for a PR labelled `sensitive`, a `security-review` reviewer — two agents: one agent
   never posts both verdicts of a first review. Brief: the
   PR number and head SHA, the tier, slot `k`, the scratchpad prefix; for `review-pr` also the diff, the
   requirement files and the items the PR closes (the reviewer reads the rest of the module only when needed);
   `security-review` of a `sensitive` PR stays full. Checking CI is your job before merge: the author does not wait
   for it. A red CI goes to a new Sonnet agent with `investigate-ci-failure` (in a Workflow run the script starts it) and
   you read only its one-line conclusion; an author at ≈ 150 k tokens hands over ([`implement-requirement`](../implement-requirement/SKILL.md), «Stop and hand over»).
4. **Batch**: wait for both reviews, then send **one** fix request (`fix-review-findings`) to a fresh `pr-author`
   agent: the review IDs, which patch wins where reviewers conflict (your decision), which non-blocking items
   are fixed in this round and which are recorded (only money, data, security or a broken requirement item →
   «Follow-ups»). Never forward items one by one. The fix agent works from the reviewers' ready patches on the
   lighter model, `sensitive` PRs too; when it reports that it must deviate from a patch, the fix moves to the
   main model ([token economy](references/token-economy.md) items 1 and 5). Cheap non-blocking reviewer tests go
   into a fix round only when one is due anyway and only in the tier Фундамент (merge rules, «Merge on Ready,
   follow up separately»); both verdicts Ready → merge without them. A branch behind `main` is synced by the fix
   agent as a separate commit in the same push, covered by the fix confirmation.
5. **Round 2 and confirmations**: at most two rounds caused by reviewer findings (a round after a red CI the PR
   did not cause does not count), then the reviewer gives a ready fix and confirms it. Brief: the diff since the
   last reviewed head and the reviewer's previous findings.
   - **Who**: always a fresh `pr-reviewer` agent (it starts at ≈ 16 k tokens; a resumed session pays for its
     whole context in every call); never the author's or the fix agent's session.
   - **`sensitive` PR**: one agent confirms for both reviewers: it loads `review-pr`, `security-review` and both
     reviewers' findings and posts both verdicts as two PR reviews with `commit_id`. Full `security-review` §7 when the diff adds a guard, endpoint, query
     or sensitive path, or the PR gains a `sensitive:<category>`.
   - **No agent when the fix equals the reviewers' patches verbatim**: save each patch to a file and run
     `node tools/pr-rules/patch-equal.mjs <old-head> <new-head> <patch-file…>`. `equal` and green CI on the new
     head → you confirm it yourself, as for a sync; `differs <files>` → a fresh reviewer agent confirms. A
     `sensitive` PR too, only when all hold: the security reviewer's patches are among those checked, `equal`,
     CI green, the diff adds no guard, endpoint, query or sensitive path, and patches of different reviews do
     not touch the same file; otherwise the agent above confirms (`security-review` §7). Ledger role `c:L`.
   - An author's fix after «Changes requested» is otherwise confirmed only by a reviewer agent; the lead confirms only a
     sync with an unchanged diff ([merge checklist](references/merge-checklist.md), «The lead confirms a sync
     itself», [detail](references/merge-sync-confirm.md); `sensitive` too).
   - Models: [token economy](references/token-economy.md) item 1.
6. **Merge** (squash) only through `tools/pr-rules/automerge.mjs`, which waits for CI to finish on the **exact head SHA**; no
   other path (no private script, no manual merge) exists. Conditions: CI green, the latest `Verdict: Ready` (and for `sensitive`
   `Security verdict: Ready`) names it, the owner decision recorded for `owner-decision` PRs, the owner's approval
   for cloud or production, no unanswered owner «stop» or question (read the PR comments before every merge).
   Order, `behind_by`, syncs, confirmations and the CI wait command:
   [merge checklist](references/merge-checklist.md) (read before every merge).
7. **After merge**: the branch is deleted; reset the worktree to the new `main`
   (`git fetch origin main && git reset --hard origin/main`) or remove it; drop its test databases. The plan row's «злито (#N)»
   is set by `plan-status-sync` (PR «plan-status: sync»), from the PR's «Рядок плану» line: do not type it.
   **Worktree cleanup** (owner decision 2026-12-10): after each merge run `node tools/worktree-clean/index.mjs --remove
   --archive-dir <scratchpad>/worktree-archive` (default without flags: report; no force option exists). It removes
   worktrees whose HEAD commit belongs only to merged or closed PRs and skips the main checkout and open PRs; a dirty
   worktree is archived (diff vs HEAD + `git status --porcelain`), not removed, and listed for you: never force-remove
   it without the owner's explicit OK. Once a day run it without flags; tell the owner only when its last line says
   `tell the owner: yes` (more than 10 worktrees remain or any is dirty). The agents' own cleanup rule: AGENTS.md. The PR's
   «Follow-ups»: money, data or security → an issue each; the rest → the module's issue ([process
   limits](../../references/process-limits.md), «Follow-ups»), linked from the merged PR. Unmerged
   **reviewer probes and tests** are posted at once on that issue inside `<details>`, split if over 65 000
   characters.
   **Token and time accounting** (mandatory): each agent's description or label names its PR (`PR #N`); `batch` and
   `wakes` once a day, run by the lead ([token accounting](references/token-accounting.md)).
8. **Report to the owner**: «Мовчання в чаті» above; questions: §2.
9. **Follow-ups**: an open follow-up about money or data loss gets a plan row (next wave's queue; urgent:
   `plan-wave` §4a); the rest are sorted once into closed
   or the MVP list. A follow-up sweep (row `R`) runs only when the lead proposes it and the owner agrees; none is
   scheduled by count ([process limits](../../references/process-limits.md)). Small process changes: [lead communication](references/lead-communication.md), «Batching
   process changes».

**Workflow trial**: a PR may run as one Workflow-tool script; steps 2–6 stay its rules ([workflow trial](references/workflow-trial.md)).

Rare cases — [stacked PRs and CI that cannot run](../../references/stacked-and-blocked.md) (read when a PR depends
on another open PR, or CI cannot run: then stop merging and tell the owner at once).

**Lead sessions** — [restarts](references/restarts.md) (read at the start, after a restart or an agent cut off by a
limit and after a compaction); a new session, the automatic restart and the start message:
[new session](../../references/new-lead-session.md); the combined process and external review once a week on
Fable, a scheduled task in a fresh session: [weekly review](../../references/weekly-review.md). Models, resumes and the daily budget:
[token economy](references/token-economy.md) (read when you choose a model or write a brief); accounting: [token accounting](references/token-accounting.md).

## 2. Owner

- Questions to the owner: one numbered list, each with options and your recommendation; only real product
  questions (AGENTS.md «Ambiguity»). Improvement proposals: [lead communication](references/lead-communication.md).
- **Questions for a later release**: not repeated in chat; recorded once in
  `docs/plans/owner-questions-later.md` (`Q-NNN`, type П Р Т В У, release key, source, question, options with the
  recommendation, «Потрібна до», status; rows are never deleted) and raised only when «Потрібна до» comes.
- **Batch the questions**: non-urgent questions and «told afterwards» notes go together in one message with the
  next merge report or decision request. Urgent ones go at once, alone: a blocker that stops all parallel work,
  billing or CI that cannot run, anything about security (a leaked secret, a finding in `main`, a production
  risk). While a question waits, keep the other branches moving.
- Anything the owner must do in a web console → a browser task (`browser-task`), never a request for keys in chat.
- **PoC requirements freeze**, the daily requirements docs PR and where decision-log files go: [lead communication](references/lead-communication.md), «PoC
  requirements freeze» (read when the owner asks for a new PoC feature or a decision needs a docs PR).
  Decision-log files go as a separate commit in the PR they concern, or in the next PR under review when that PR is already
  merged; no separate decision-log PRs (owner, 2026-12-12). Requirement clean-up PRs: at most one a day.
- Record every owner decision the same day in its own new file `docs/decisions/log/YYYY-MM-DD-<short-slug>.md` (AGENTS.md
  «Where things are»); the lead's small decisions of one day go into one file `YYYY-MM-DD-lead-<slug>.md` (owner, 2026-12-10, proposal 25); the line «швидкість, вартість, якість, увага, ризик» stands only in the owner's process decisions (proposal D5).
  In the PRs that implement an owner decision it is written as `Рішення власника (YYYY-MM-DD): схвалено …`. When the
  owner answers «все як радиш» (or similar), the entry quotes the questions with their options verbatim. A small
  detail you decide (AGENTS.md «Ambiguity») goes into the decision log, the PR body and the document it shapes as
  `Рішення ведучого (YYYY-MM-DD; власник не схвалював; вага: гроші|дані|обсяг|дрібне; <ID або PR>): <що вирішено>; <чому>.`
  (вага — що поставлено на кін: гроші, дані, обсяг чи дрібне); it becomes an owner
  line only when the owner answers.
- **Критичне технічне рішення** (owner, 2026-12-11: «хочу щоб технічні питання схвалював не я, а незалежний рецензент»; scope:
  «мова про критичні технічні питання»; lead's default split, the owner may correct it; [log](../../../docs/decisions/log/2026-12-11-owner-tech-decisions-reviewer.md)).
  The single definition; AGENTS.md, `review-pr`, `security-review` and the merge rules point here. It is a technical choice
  (implementation, infrastructure or tooling) that changes neither product behaviour, UI texts, money or data semantics,
  costs, nor process rules, **and** that until now would have gone to the owner or touches a `sensitive:*` area: infrastructure
  and TLS/server setup, deploy and pipeline, auth and crypto choices, data migrations, anything irreversible or costly to
  undo. It is approved not by the owner but by an independent reviewer (`pr-reviewer`, a session other than the author's;
  Opus when the PR is sensitive) in a PR review: `review-pr` or `security-review` lists each such decision in the PR body,
  approves or rejects it by name, and the body records it as
  `Технічне рішення (YYYY-MM-DD; схвалено незалежним рецензентом, review <id>): <що вирішено>; <чому>.`
  CI (`pr-rules description`) requires a numeric review id on every such line and, in CI, that the id is a review on this PR; it
  does not require such a line in every PR. Small details stay `Рішення ведучого`. Product, UX, money, costs, cloud
  spending, process rules and requirement scope stay with the owner («Рішення власника»), and a PR with the label
  `owner-decision` needs a line `Рішення власника (YYYY-MM-DD): …` (CI checks it). A decision with weight `гроші` or `дані` the lead may take, but then lists
  every such decision with that weight in the next message to the owner.
- **Issues labelled `owner-answer`** (the owner answers a question there): at each segment start ([restarts](references/restarts.md)) list them
  (`gh api 'repos/minakovval/Willowsum/issues?labels=owner-answer&state=open&per_page=100'`). For each: record the decision in
  `docs/decisions/log` the same day, move the answer into the plan row it affects (decided option and a log link),
  comment the link on the issue and close it. A requirement text that must change goes to `change-requirement`.
  Before a decision about money, data or scope that rests on such an issue, the lead lists those answers in the next message to
  the owner for confirmation (owner decision 2026-12-06, Q2 «а», [log](../../../docs/decisions/log/2026-12-06-owner-dashboard-key.md)).
- **An answer the owner gives in chat** (owner decision 2026-12-10: mark it at once, then the usual process): in the same turn,
  before anything else, run `node tools/owner-answers/mark.mjs Q-NNN --pick <letter> --text "<option text>"` (or without
  `--pick` for a free answer, `--comment` for the owner's words) for each question answered. The dashboard stops asking at its
  next build; the issue then goes through the steps above like one sent from the page.
- **GitHub errors**: [retry rules](../../references/github-errors.md) (read on 502, 503 or «token store
  unavailable»).

## 3. Parallel branches

How many branches and agents run at once: AGENTS.md «Parallel branches»; more wait in a queue.
- **Slots** count agents: give each of the first ten a slot `k` (1–10) in its brief; a Sonnet agent beyond the ten
  has no slot, no dev-server port and runs only `pnpm db:test`. Keep a table slot → agent → branch → worktree.
  Ports and processes of a slot: [own ports](../../references/own-ports.md).
- **Keep 7 busy**: after each merge or finished agent count the active branches (open PRs of the lead, printed by
  `automerge.mjs`, plus authors without a PR yet); fewer than 7 → start the next authors from the «Lead state» queue
  in the same turn.
- **Different files**: choose parts in different modules; two PRs that change the same files go one after the
  other. Before starting an author, check the brief's files against the files of open PRs
  (`gh api repos/{owner}/{repo}/pulls/N/files`).
- **UI in parallel**: a UI row whose server part is merged may run alongside the server rows — 3–4 UI authors on
  stages 1–3, within the limits above; which rows and when, and the «Планування» pause: the stage table of
  `docs/plans/poc-wave-2.md`. Pick them in step 1.
