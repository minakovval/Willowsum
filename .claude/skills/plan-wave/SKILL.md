---
name: plan-wave
description: Plan the next Willowsum delivery wave — take the PoC slices that tests do not cover yet (`node tools/req-check/index.mjs --coverage`) with their `*.poc.md` views, order them by dependency (modules and ARC rules first, components before screens), group them into PRs of a reviewable size, size each row in SP with P10/P50/P90, set a one-sentence wave goal, mark owner questions, and write `docs/plans/wave-N.md` in the format of `poc-wave-1.md`; also the wave's scope-change log, end-of-wave report and `wave-N` tag (release order and `release-<key>` tags: `plan-release`). Use when the lead plans the next wave (one weekly-limit week), the current wave is nearly done, or a wave ends.
---

# Plan the next delivery wave (lead)

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-18

A wave: AGENTS.md «Terms»; `wave-N`, numbered on from wave 3, independent of releases. Every release has at least one
wave file (`plan-release`); a PR body names its row as «Рядок плану: wave-N.md …». A wave takes rows of the current
release (`docs/plans/releases.md`) and may close one release and start the next. A release plan whose volume exceeds
one week may keep one `wave-N.md` until its start is dated: the file says so in its «Тиждень ліміту» line, and at the
start the lead splits the queue into one wave file per limit week. Row groups are «група», not «етап» or «реліз».

Input: `main` near the end of the previous wave. Output: one docs-only PR with `docs/plans/wave-N.md` (N = the next
free number; waves 1–3 keep `poc-wave-N.md`), in Ukrainian, in the format of `docs/plans/poc-wave-1.md`. You plan; you
do not change requirements (`change-requirement`) or write code. Planning runs on a Fable agent
([token economy](../pr-pipeline/references/token-economy.md)). `docs/plans/**` needs no owner decision
(`OWNER_DECISION_PATHS` in `tools/pr-rules`), but every owner question is marked in the plan.

## 1. What is left

1. `node tools/req-check/index.mjs --coverage` → «Slices with tests»: a PoC slice is uncovered when it is missing from
   that table or has items in «Not covered».
2. `docs/traceability/release-poc.md` (generated, not committed: run `node tools/req-check/index.mjs --quiet
   --traceability` first, or take the `traceability` artifact of the latest «Requirements traceability» run on `main`)
   → «Migrated slices» (module, «Depends on», «Design») and «Build sequence» (topological levels, not waves). Take every
   PoC slice from it that step 1 does not show as covered.
3. Drop slices already in an open PR or in the previous plan's rows still in progress; say which in the plan. Open PRs
   through REST (`gh pr list` uses GraphQL, blocked in cloud sessions):
   `gh api 'repos/{owner}/{repo}/pulls?state=open&per_page=100' --jq '.[] | [.number, .title, .head.ref] | @tsv'`.
4. For each remaining slice read only its view, best with `node tools/req-check/index.mjs --show <ID>@PoC`: the
   «Зв'язки» header (Залежить від, Дизайн, Спільні правила, Модуль) and the size of FR / AC / EC. Do not read sources or
   other releases. For a wide pass use a read-only subagent and keep only its table.

## 2. Order by dependency

1. Start from the «Build sequence» levels: a slice goes after everything in its «Залежить від».
2. Then the code-level order the views do not state:
   - **Modules first.** A slice whose module (`Модуль`, ARC-01 catalogue) does not exist yet in `apps/api/src/modules/`
     waits for a PR that creates it with the scaffold generator; group slices of one new module after that PR.
   - **ARC rules before their users.** ARC-11 (ledger) before anything that moves money; ARC-03 (isolation) and ARC-07
     (API contract) before a new endpoint; ARC-05 (adapters) before a provider; check the view's «Спільні правила» for
     ARC, NFR and П-rules that need code first.
   - **Components before screens.** A screen, flow or journey (SCR, FLW, JRN, UX, GRID screens) goes after every DS,
     CMP and CHT component it uses (`Дизайн` S-ids → `docs/ux/` screen map; boards in `design/canvas/`); a missing
     component gets its own `screen-from-canvas` PR first.
   - Backend before the UI of the same slice (`implement-requirement` splits them).
3. A cycle or a dependency on a slice of a later release is a finding: a scope question goes under «Що потрібно від
   власника»; otherwise decide the order and record it as a lead decision.

## 3. Group into PRs

- One PR = one requirement ID or a small group in one module (AGENTS.md «Process», step 1), small enough for one review
  round (step 5); a component with its states is one PR (`screen-from-canvas`). Split larger slices by criteria
  (backend / UI, or AC groups) into parts a), b), c).
- Mark **Ч** a PR that touches auth, permissions, encryption, money, schema, pipeline or infrastructure
  (`tools/pr-rules/lib/paths.mjs`); it needs a security review.
- Independent parts go into separate sections (A, B, C …) that run as parallel branches (limits and UI rows of merged
  server parts in parallel: `pr-pipeline` §3); two PRs that change the same files go one after the other.
- **Requirements sweep before each section** (item 3 of `plan-release` §4a): a section that builds a product area
  (money, import, planning, screens) starts with a row `<X>0` — one `change-requirement` PR that removes the
  contradictions between that area's PoC slices, their cards and the canvas boards (or turns them into owner questions)
  before the section's first code row. Server and screen sections of one area share the sweep of the first of them
  unless the screens add boards of their own.
- **Size**: no row above 600 lines added plus deleted (tests and generated files apart); split it into parts a), b)
  (size rule: AGENTS.md step 5).
- **Old money and data follow-ups** #493, #582, #674, #683 (they block the PoC exit): the first rows of the next wave;
  check each issue's state before the row is written.
- **Follow-up sweep**: a row `R` only when the lead proposes it and the owner agrees (`pr-pipeline` step 9); not
  scheduled by count.
- **Count**: PRs per section and in total (with the sweeps and follow-up PRs) and the number of Ч PRs; SP: §3a.

## 3a. Size in SP and fit the week

Standard: `docs/process/sp.md` §1–2 (formula and scale only there).
1. **Blind estimate** (`sp.md` §2.2): one agent of a lighter model per batch of 7–10 rows, from the row text only,
   before any work. Never revised; the actual size goes to the PR, not to the plan.
2. **SP** from P50 by `sp.md` §1.
3. **Per row** also: the requirement item IDs it closes, its class (UI/потік, нова серверна вимога, серверний хвіст,
   інфраструктура/процес, закриття покриття/тести) and the planned model per role.
4. **Fit**: baseline = the item pace of the last 5 working days (items merged per day × days left in the limit week);
   next to it the SP forecast P50/P80 once the SP price exists (20–40 PRs). First set aside the one reserve from the
   token journal (`plan-release` §2; defects and tech debt come from it, trigger of a defect / debt wave:
   `defects-and-debt.md` §4); then take rows in order until the baseline is used; the rest is the next wave's queue. Reserve left unused at the end goes to the
   next queue rows.
5. **Item DoR** (owner, 2026-12-18; formerly STANDARD.md criterion 22): a row takes only approved requirements with no
   open Р question, and its blind estimate is at most 8 SP; 13 SP or more — split it.
6. **Goal**: one sentence — what the owner can do or see at the end of the week.

## 4. Owner questions

Go through each view for real product questions (AGENTS.md «Ambiguity»), conflicts between views, and anything the plan
needs from the owner (accounts, browser tasks, approvals for cloud or production). Mark each in its row («питання
власнику, п. N») and list them in «Що потрібно від власника»: numbered, with options and your recommendation. Small
details you decide are «Рішення ведучого» (format: `pr-pipeline` «2. Owner»).

## 4a. During the wave: scope change

An item found during the wave (a follow-up, an owner request, a new plan row) goes to the next wave's queue. An urgent
one (blocker, money, data, security, owner's explicit request) may enter the current wave; record it at once in the
plan's «Зміна обсягу» table: date, row, SP, reason, who decided, and the row it displaced (if any). No weekly scope
freeze.

## 5. Write `docs/plans/wave-N.md`

Follow `poc-wave-1.md`:

1. `# Хвиля N: план PR` (the first line names the release key after «реліз» or «позначка»: the release gate reads it),
   the «Створено / Оновлено» line, the limit week (dates of the two Thursday resets), the tag `wave-N` (and
   `release-<key>` when the wave closes a release), `**Мета хвилі:**` one sentence (§3a), an intro: source
   (`release-poc.md`, the `--coverage` run and its date), number of slices, totals (PRs, Ч PRs, SP, the reserve in SP, baseline and SP forecast P50/P80).
2. `## Що вже є в \`main\`` — table «Що | Звідки | Які зрізи хвилі N частково покриває».
3. `## Порядок PR` — the Ч legend, then the groups `### A. …`, `### B. …` with tables
   `| # | PR | Що входить | Пункти | Клас | P10/P50/P90 | SP | Моделі | Ч |` (PR titled `<ID>: <що>`; what is left for
   later goes into «Що входить»), numbering on from 1, and a closing paragraph on the order inside and between sections.
   The dashboard assigns every row to a release from the title's «(реліз <key>)»; a wave that mixes releases names the
   other release in the `### X. …` part heading (by key or name), because a row's own text does not override the
   title. An answered owner question keeps its date in the plan («(відповіді YYYY-MM-DD …, у п. N)»), so the dashboard
   stops counting its rows as waiting for the owner.
4. `## Гілки` — the branches and worktrees (AGENTS.md «Parallel branches»).
5. `## Що потрібно від власника` — the numbered questions of §4.
6. `## Черга наступної хвилі` — rows that did not fit, then items found during the wave (§4a).
7. `## Зміна обсягу` — the table of §4a, empty at the start.

Prettier is not run on `docs/` (`.prettierignore`); `node --test tools/req-check` must stay green. Scratchpad files
only under a prefix or subfolder unique to the PR and role (`pr153-plan/`), never a generic name like `body.md`.

GitHub 502 / 503 / «token store unavailable» → [retry rules](../../references/github-errors.md) (read when it happens).

## 6. PR

Title `PRC-02: wave N plan`; body from the template («Requirement»: the plan file and `release-poc.md`; «Acceptance
criteria covered»: none, a plan; «How it was tested»: the commands run). Before every push and every body change:

```
git fetch origin main
node tools/pr-rules/index.mjs local --title "<the PR title>" --body-file <scratchpad>/plan-wave-N/body.md
```

Exit 0 required — [details](../../references/local-pr-checks.md) (read when the output is unclear). One `review-pr`
pass on a lighter model: every uncovered PoC slice is in a row or listed as left out with a reason, no row comes before
what it depends on, Ч marks match the paths, owner questions are marked, every row has P10/P50/P90 and SP, the goal is
one sentence. Then report to the owner in Ukrainian: the estimate, the first PRs, the questions.

## 7. Wave end

At the limit reset that ends the week (Thursday):
1. **Tag** the last `main` commit of the wave with the light tag `wave-N` (no GitHub Release, no `poc-*` tags): the
   owner, or the lead on the owner's decision, sets it (`tools/wave-notes/README.md`; agents never create tags).
   `.github/workflows/tag-notes.yml` writes the notes since the previous `wave-*` tag to the run summary; they go into
   the report. A wave that closes a release also gets `release-<key>` with a GitHub Release (the PoC exit:
   `release-poc`) — release close and its DoD: `plan-release` §7.
2. **Report** to the owner in chat, Ukrainian, in this order:
   - **«Чекає на вас»** first: what is blocked on the owner, for how many days, most blocking first (same source and
     order as the dashboard block). The owner's time is not budgeted and work never waits idle; if the rows that do not
     wait on the owner are less than a week of work, say so in a line of its own.
   - **План**: planned rows, SP and items; merged ones; the goal met or not, in one line.
   - **Дефекти**: `bug` issues opened and closed by severity, SP spent against the reserve, the share of defects in
     tokens and their origin (`defects-and-debt.md`); a proposed defect or debt wave when its trigger (§4 there) is met.
   - **Сигнали якості**: count three: a red `main` after a merge without a sync; an e2e failure after a merge; a defect
     in a PR whose confirmation was shortened (a lead confirmation of a sync, or no agent after `patch-equal`). Two or
     more in a wave → say so and propose a fix of the rule that allowed them.
   - **Зміна обсягу**: the scope-change rows (§4a).
   - **Техборг**: open `tech-debt` volume in SP, its trend over the last weeks, SP spent against the reserve; from beta
     also the top `feedback` themes of the wave.
3. **Owner check**: one short request — what to click (screen and path in `pnpm local:dev`) to see the goal.
4. The unmerged rows and the queue start the next plan (§1).
