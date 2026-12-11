---
name: flow-redesign
description: Analyse one Willowsum user flow end to end and redesign it with the owner — e2e walk of the current product, problems with IDs, the requirements that govern the flow, principles and hypotheses checked by independent reviewers, a prototype on the canvas, the owner's review through artifact comments, a «rule gaps» board, then a requirements draft with an impact analysis of existing requirements and a hand-over to the lead. Use when the owner asks to analyse, rethink or redo a flow («переробити флоу», «ідеальний флоу», «як має бути»), not to build a screen from an approved board (`screen-from-canvas`) or to edit requirement text (`change-requirement`).
---

# Redesign a flow

**Створено:** 2026-12-11

Built from the first-import redesign session of 2026-12-11 (canvas «Willowsum · Перший імпорт: ідеальний флоу», PR
#1480; what worked and what did not: [retro](../../../docs/design/flow-redesign-retro-2026-12-11.md)). The skill adds no
process of its own: it runs inside [canvas process](../../references/canvas-process.md),
[design before code](../../references/design-before-code.md) and the UI texts rules of
[ARTIFACTS.md](../../../docs/design/ARTIFACTS.md). Where they say more or say otherwise, they win.

Input: a flow named by the owner (e.g. «перший імпорт», «додати рахунок», «розбір транзакцій»). Output:

- proposal boards for every step of the flow, each the owner has chosen, with its «Тексти» block, and a «Прогалини в
  правилах» board where every card has the owner's decision;
- one docs-only PR: the canvas snapshot, the design note, `requirements-draft.md` with texts and the impact analysis,
  the decision-log files;
- a hand-over to the lead: release planning (`plan-release`) and the requirement batch (`change-requirement`).

This skill never edits `docs/requirements/` and never writes code. It never sets a board to «Затверджено» (that needs
the rules in the requirements, canvas process rule 9). The design session proposes; the owner decides; the lead plans
and assigns.

**IDs used in this skill** (so they do not clash with the П-rules of `00-general.md` or a batch's board numbers):
scenarios `С1`, `С2`…; problems `ПР-С1-1` (per scenario) and `ПР-0-1` (shared); principles `ПП-1`…; hypotheses `Г-1`…;
questions to the owner `ПВ-1`…; variants of one board `А`, `Б`, `В`.

## 0. Frame the work (before anything is drawn)

Ask the owner, in one message, with a recommendation for each (question format: §7):

1. **Scenarios.** Two or three concrete situations, «С1. Користувач має… і хоче…». The flow is judged against them.
2. **Target release.** Which release the new flow goes into (current, a later one, a new micro-release). It decides what
   may change: a built and tested slice changes only if the owner says so. In the first-import session this came last
   and reopened several questions.
3. **Bounds.** What may change (screens, components, behaviour, data model) and what is out (mobile widths, dark theme,
   roles). A scenario left out is written down as «поза межами» with the owner's decision, not silently dropped.
4. **Where to draw.** By canvas process rule 8 the boards go on the page «Пропозиції» of the main canvas, as one batch
   with its number in the board titles. A separate canvas only if the owner asks for one (the first-import session used
   one); then record that as an owner decision.
5. **Success measures.** How we will know the flow is better: e.g. time to the first useful screen, share of decisions
   the system makes, share of finished drafts. They go into the design note and later into the flow requirement.
6. **Real data.** Agents never read real bank files (AGENTS «Privacy»). If a hypothesis depends on the shape of real
   files, list which anonymized samples the owner would have to prepare; until then the hypothesis stays «не перевірено».

Record each answer the day it is given (§9.2).

## 1. Current state: walk it, then read it

1. **Walk the real product** on the current `origin/main`. Run the app and take screenshots the way
   [screen-from-canvas](../screen-from-canvas/SKILL.md) §6 does (Playwright, 1280 px), as a new user with an empty
   space and as a user with synthetic data (`tools/synthetic`). Scripts and screenshots go to the session scratchpad,
   never into the repo. Screenshot each step: these are also the base for the boards (§4.2).
2. **Check against the code.** For every surprise, find the code path (`apps/web/src/...`) that causes it.
3. **Problems table.** One row per problem (`ПР-С1-1`…), one sentence, what was seen, not what to do. Mark what was
   inferred from code and not seen.
4. **Requirements map.** For each screen, requirement and component the flow touches, run
   `node tools/req-check/index.mjs --impact <ID or screen>` and `--show <ID@release>`; add what `--impact` does not see
   with `grep -rl` over `docs/requirements/` for the screen names, buttons and entities. Include shared rules (SCR-02,
   DS-01, П-rules). Per requirement: ID, release, the FR/AC the flow depends on, the tests in «Перевіряється», and
   every place where the requirement itself causes a problem of the table. This map is reused in §8.

## 2. Principles, flow, hypotheses

Write `docs/design/<flow-slug>.md` (the design note): scenarios, success measures, problems, principles (`ПП-n`, one
sentence each that a screen can be tested against), the flow as a table «Крок · Дошка · Що бачить і робить користувач ·
Переходи», and hypotheses (`Г-n`): the assumptions the flow rests on, each falsifiable.

## 3. Independent review of the flow

Give three reviewers (Agent tool, at least two different models) the scenarios, the problems, the flow table and the
hypotheses — not your conclusions or preferences. Ask each for a verdict per hypothesis (підтверджено / частково /
хибна) with the reason, for scenarios the flow misses, and for steps that contradict a principle. Write the verdicts
into the design note, change the flow (version 2), list what stays open. In the first-import session two of seven
hypotheses turned out wrong before anything was drawn.

## 4. Prototype on the canvas

Read [canvas boards](references/canvas-boards.md) for the mechanics. Content rules:

1. **One board per step**, plus boards for what follows it (re-import, undo, an unfinished state). Title: batch number,
   step and state shown, board state («2026-12-11 · 3 · Категорії · Пропозиція»).
2. **Draw on top of fresh screenshots** of the app (canvas process rule 12.1): shell, header, tabs, tables, buttons come
   from the screenshots of §1.1 and from the component requirements (CMP-*, DS-*), never invented (design before code
   rule 11). Before using a component, read its requirement and take its sizes, tokens and states from there. A board
   that shows an existing screen copies that screen.
3. **«Тексти» block** beside every board of a screen, in the format of ARTIFACTS.md «Тексти інтерфейсу», once the owner
   has chosen the variant. Variants still under discussion get no block.
4. **Synthetic data only**, plausible and the same across boards (accounts, merchants, counts).
5. **Text rules** (DS-04, CMP-07): dates with the year («12 груд. 2025 р.»), minus «−», currency after the number.
6. **Explanations** go into canvas notes beside the board (design before code rule 7), never inside the UI; only those
   the owner needs for a decision. No structure nobody asked for: no groups, extra links or helper text the step does
   not need.
7. **Interaction** only as state inside one board (a toggle that opens a panel, a question under a row). Boards are not
   linked to each other (design before code rule 10); every screen's entry points are written in the flow table.
8. **A new visual sign** (an icon, a handle, a marker): first write what it must tell the user and look for an existing
   pattern in the system; only then draw variants.
9. **Accessibility** of every new pattern: keyboard order, focus ring, what a screen reader says. Write it on the rule
   card (§6); check focus and contrast on the board.
10. Before each publish: the render check and the text lint (references), and the sha check of the live version.

## 5. Owner review through comments

Read [owner review loop](references/owner-review-loop.md). The owner comments on boards; each comment is answered in
its thread after the change is published; the session gets one line; the agent never resolves a thread. A redesign is a
new board beside the old one; when the owner picks, the board not chosen is archived (canvas process rule 9: «Архів ·
замінено на <board>» in its title, moved to the end of its row). A board is deleted only on the owner's explicit word.
A fix covers the whole screen: the reply names the root problem and the CMP/SCR/DS rule the change follows.

When every step has a chosen board, walk the prototype with the owner scenario by scenario (С1, then С2…), board by
board, and note what is missing. The chosen board gets «Пропозиція · обрано власником <date>».

## 6. Rule gaps board

Patterns no CMP/SCR rule covers (a «left vs right» comparison table, a decision column, a question under a row, a tile
that opens a panel) go on one board «Прогалини в правилах: N прикладів для рішення» —
[rule gaps](references/rule-gaps.md). Each card is a generalized rule with a small example; the owner decides each
(«додати», «ні», «переробити»); the decision line goes on the card with the date and the target requirement. A rejected
card is archived like a board, deleted only on the owner's word.

## 7. Questions to the owner

Every question carries, in this order: **where to see it** (board), **what the requirement says now** (ID, item, short
quote), **what the canvas does**, **options** (а, б, в) with what each costs, and **your recommendation with the
reason**. Number them (`ПВ-1`…) so answers can be short («1. б, 2. згоден»). A bare question costs a second round: in
the first-import session the owner asked for more context every time it was missing. Do not ask about a requirement
change that only follows from a board the owner has already chosen (canvas process rule 12б); list it in the draft.

## 8. Requirements draft and impact

When the boards and rule cards are decided, write `design/canvas-proposals/<batch>/requirements-draft.md` —
[requirements draft](references/requirements-draft.md):

1. **Release and decisions** first: the target release, the answered questions with their decisions.
2. **Texts** for every decision and every affected item: where, now, new text in the requirement's own style with
   acceptance criteria, source.
3. **Impact on existing requirements**, from the map of §1.4 plus a fresh sweep. Each row: requirement and item, what it
   says, what the new flow says, action — **переробити / прибрати / відмінити / переглянути** — and why. Include the
   tests the changes touch. Every «переробити» row gets its text; every «переглянути» row is closed («змін не треба,
   бо…» or a text).
4. A question that blocks a text stays a question; no text is invented for it.
5. An independent reviewer (another model) reads the draft against the requirement sources before the hand-over.

## 9. Into the repository and to the lead

1. **The PR**, one, docs-only, draft:
   - title `<ID>: …` — the flow requirement (FLW-n); if there is none or several, the requirement the flow changes most;
   - body per `.github/pull_request_template.md`, «Вид роботи: накладні», the SP line (owner decision 2026-12-11), «Owner decision» filled per
     [merge rules](../../references/merge-rules.md) when the PR carries decision-log files;
   - files: `design/canvas-proposals/<batch>/` (snapshot of the live canvas, taken with `list_files` + `read_file` as
     ARTIFACTS.md «Як оновити знімок» says; README with the board list; `requirements-draft.md`),
     `docs/design/<flow-slug>.md`, `docs/decisions/log/…`, the canvas row in `docs/design/ARTIFACTS.md`.
   - Refresh the snapshot after every round of decisions, not only at the end.
2. **Decision log.** Every owner decision (an answer to a `ПВ`, a decision line on a rule card, a chosen variant that
   sets a rule) goes into `docs/decisions/log/<date>-<slug>.md` the same day, with a link to the board or the draft
   (design before code rule 4). Before pushing, `node tools/req-check/index.mjs --check-decisions` must pass.
3. **Before each push:** `git fetch origin main`;
   `node tools/pr-rules/index.mjs local --title "<title>" --body-file <file>`; a secrets check of
   `git diff origin/main...HEAD` (CI job `secrets` runs gitleaks; locally `gitleaks git --log-opts=origin/main..HEAD`
   when gitleaks is installed, otherwise a `grep -nE` for key- and token-shaped strings).
4. **Hand-over.** The design session asks the lead, through the owner, for two things, with the PR link: the release in
   `docs/plans/releases.md` (`plan-release`), with the design session's rough size in SP per area of the impact table;
   and a `change-requirement` batch for the draft.

## 10. Close

Write a short retro next to the design note: what worked, what cost extra rounds, what was not done. Save durable owner
feedback about working style to memory.
