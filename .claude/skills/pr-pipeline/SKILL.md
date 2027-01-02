---
name: pr-pipeline
description: Run one Willowsum PR from task to merge — author, reviews for a full PR, one fix round, merge, token records. Use when a thread leads PRs.
---

# PR pipeline

**Створено:** 2026-11-12 · **Оновлено:** 2027-01-01

For the thread that leads a PR. Rules: AGENTS.md «Process». The thread runs on Opus and leads; Sonnet writes the code.

## 1. Steps

1. **Estimate first** (owner, 2026-12-26): nothing starts without a recorded estimate. Code and documents: SP;
   the author opens the branch with an empty commit that carries the `SP:` line of the PR body (lead's decision,
   2026-12-26). Research: a question and a cap in dollars, in the thread's first checklist. At 2× the estimate (SP × the current SP price, or the cap) stop, ask the owner
   and say why it grew
   ([sp.md](../../../docs/process/sp.md) §2).
   **Pick** one topic, or one batch of small fixes (batching: owner, 2026-12-27; the limits below: lead). Small: about
   150 changed lines or fewer (P50), no requirement change, no question to the owner. Tasks wait in the queue until
   together they make about 300 lines or the working day ends; then the list is closed, gets one SP estimate, and only
   then the work starts. A new fix goes to the next batch. One commit per fix; the title takes the ID of the largest
   fix; the body lists every fix with its ID or issue. A fix that holds the others back leaves the batch.
   Always alone, never waiting: anything `sensitive` (money, import, sign-in, security, people's data, database schema,
   infrastructure, pipeline), agent rules and every S1.
   Check that no open PR changes the same files (`gh api repos/{owner}/{repo}/pulls/N/files`).
2. **Author**: a `pr-author` agent (Sonnet; Opus for money, encryption, schema) with `implement-requirement`, in its own
   worktree; for a screen also `screen-guide`, for a path of several steps `scenario-guide`, for texts people read `text-guide`, for sums, balances and the ledger `money-guide`. The brief names the `SP:` line, the ID and slice, the files to read, the branch, the session URL for the trailers, and
   `PR: #N` once it exists (token records are found by it). Do not repeat what the skill says. The PR opens as a draft.
3. **Screen check** (owner, 2026-12-30), when the PR adds a screen, dialog or wizard step, or noticeably changes one: a
   fresh `screen-reviewer` agent (description «рецензія екрана PR N») gets only the screenshots, the kind of screen, what a
   person does there and the path of the guide; never the code, the PR or the author's reasons. The screenshots: every
   page, dialog and step the PR changes, with data, empty, with an error and with long texts (from the author,
   `screen-from-canvas` §6; plain pages also from the CI artifact `screenshots`, files `*.v2.png` only), copied into a folder of their own.
   Violations go to a `pr-author` agent in one request, together with the review findings of a full PR; you compare the
   new screenshots with the table. A rule that a requirement contradicts is not fixed: ask the owner; if they already
   decided it, name the decision in the PR body. «Справа смаку» goes to the owner with the pictures and
   does not hold the merge. The PR body keeps the table with what was done about each row.
   The script `.claude/workflows/pr-cycle.js` merges without this step: do not use it for such a PR.
   **Light or documents-only PR**: then go to step 6.
4. **Full PR**: fresh `pr-reviewer` agents, never the author's session: `review-pr`, and for `sensitive` also
   `security-review` by a second agent. `review-pr` runs on Sonnet, `security-review` on Opus (pass
   `model: opus`; Sonnet may do `sensitive:pipeline`).
   Wait for both, then send **one** fix request (`fix-review-findings`) to a fresh `pr-author` agent.
5. **Confirmation** on the new head: a fresh `pr-reviewer` agent checks only the fixes and its previous findings; for a
   `sensitive` PR one agent posts both verdicts (Opus when its code changed). No agent is needed when the review says `Patch closes review: yes`
   and the author applied its patches word for word: the merge script (`merge-ready --sync-confirm`) checks that and
   posts the verdicts. At most two rounds, then the reviewer gives a ready fix; a third means the PR is closed and split.
6. **Merge**: mark the PR ready, wait for the full CI once, then `tools/lead/mq.sh`
   ([README](../../../tools/lead/README.md)); [merge checklist](references/merge-checklist.md) (read when it refuses,
   or before a sync). A red CI: `investigate-ci-failure`.
7. **After the merge**: remove the worktree; post the token record (`tools/lead/pr-tokens.sh N`, `mq.sh` does it
   itself; [token accounting](references/token-accounting.md), read when it fails or for the daily accounting). A
   leftover about money, data or security becomes an issue; anything smaller is fixed in the PR or dropped. A PR that
   changes a look: refresh the live design system now ([steps](../../references/live-design-system.md); owner
   2026-12-27); the PR is not done before that.

Two open PRs that depend on each other: the child targets `main`, says which PR it waits for, and after the parent's
merge syncs with `sync-branch`. CI cannot run at all: stop merging and tell the owner at once; local runs do not replace it.

Cost: a new thread per topic, or at about 140 000 tokens of context; one wake for the whole CI result, not one per
check; a waiting thread wakes itself (token economy); from 85 % of the weekly limit only product PRs start. Models: [token economy](references/token-economy.md)
(read when you choose a model).

## 2. Owner

- Write to the owner only about a result, a decision needed or a problem; in Ukrainian, plain words, no agent or CI
  news. A console task for the owner → `browser-task`; never ask for a key in chat.
- Ask only real product questions (AGENTS.md «Ambiguity»), with options and your advice. Questions of a later release:
  a row in `docs/plans/owner-questions-later.md`.
- **Owner's decision**: the body line `Рішення власника (YYYY-MM-DD): …`. A file
  `docs/decisions/log/YYYY-MM-DD-<slug>.md` with the owner's words only for a standing permission or a product decision,
  and where AGENTS.md asks for one (a change of requirements or agent rules).
- **Your decision** on a small detail: a line in the PR body
  `Рішення ведучого (YYYY-MM-DD; власник не схвалював; вага: гроші|дані|обсяг|дрібне; <ID або PR>): <що>; <чому>.`
  In the usual message about the merge name only the decisions that change amounts the owner already sees or how the
  product behaves; the rest stay in the PR body.
- **Critical technical decision** (infrastructure, deploy, sign-in, encryption, data migration, anything costly to undo)
  that changes no product behaviour: the independent reviewer approves it, recorded as
  `Технічне рішення (YYYY-MM-DD; схвалено незалежним рецензентом, review <id>): <що>; <чому>.`
- **PoC requirements freeze**: no new PoC features until stages 1–3 of `docs/plans/poc-wave-2.md` (Рахунки, Транзакції,
  Імпорт) are done. Not frozen: bug fixes, foundation changes the owner approved, answers that unblock the current work,
  moving scope to a later release.
