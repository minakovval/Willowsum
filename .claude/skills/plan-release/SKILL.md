---
name: plan-release
description: Plan or re-plan Willowsum releases (релізи; formerly «етапи») and prepare the next release — count the uncovered requirement items per release in story points, order releases by dependencies, design, legal and external prerequisites, run the stepwise release preparation (script → agents → script, one table per step), collect the owner's functional questions in the register, and write `docs/plans/releases.md`, the release card and, after the PoC closes, the release's `change-requirement --move` batch. Use when the owner asks to (re)plan releases, when a release closes and the next one needs preparation, or when the remaining scope changes by more than one wave.
---

# Plan and prepare releases (lead)

**Створено:** 2026-12-03 · **Оновлено:** 2026-12-18

A **release** (AGENTS.md «Terms») is a usable increment with a stable latin key, a measurable exit condition, its own
DoR and DoD, and git tags. The key is the identifier, the number only the order. Order, number and name live in
`docs/plans/releases.md`; `req-check` (`releaseIndex`) and `tools/wave-notes` read the order from it, and a key missing
from it is an error. «Етап» is «реліз» in current texts, file names, flags and tags; historical data keeps «етап»
(journals, `poc-wave-1…3`, decision logs), the journeys keep «етап шляху».
Waves: `plan-wave`. Every release has at least one wave file (`docs/plans/wave-N.md`): the card's rows are delivered
through wave rows, the card links its wave file, a PR body names its row as «Рядок плану: wave-N.md …».

You plan; you change requirements only through `change-requirement`, never code. Planning runs on the planning model
(as `plan-wave`). The plan needs the owner's approval.

Not in `req-check` yet: `--release <key>` (wave-16 R3) and `--changed-since` (R9). Until a tool PR adds one, the step
that names it runs a scratchpad script over `--coverage-json` and the release says so in its card.

The release DoR is only §4a; every other file links it. Single sources — link, never restate:
`docs/requirements/STANDARD.md` (А, Б, В, Г: attributes, quality criteria, what is checked when),
`docs/process/sp.md` (SP, blind estimate, SP price, forecast), the register `docs/plans/owner-questions-later.md`,
`docs/process/release-acceptance.md` (goal, acceptance scenarios and pass), `docs/process/defects-and-debt.md`
(S1–S3, tech debt, wave reserves), NFR-18 (security gates), NFR-07 + GRID-00 (widths).

Input: `main`, the token journal, the owner's latest decisions (`docs/decisions/`). Output: `docs/plans/releases.md`;
the next release's card (Г1); new register rows; after the owner approves (and only after the PoC closes), the
release's `--move` batch PR; the tag `req-baseline-<key>` when §4a has passed.

## 1. Count what is left

1. `node tools/req-check/index.mjs --coverage-json <scratchpad>/releases-plan/coverage.json` → uncovered items (FR, AC and EC lines).
2. Count **net-new** items only: an item belongs to the first release in which its coverage key appears. Never sum
   slice views (cumulative, they double-count).
3. Items «до розбору» (release not clear yet): a separate row, never in a release's volume.
4. Items «не тестується» (D1–D4): counted separately until their release's preparation (§4, step 3).
5. Script and output stay in the scratchpad (`releases-plan/`), not in the repo.

## 2. Capacity and release size

1. Volume is in **story points**; blind P10/P50/P90 estimate per planned row before it starts, then frozen
   (`sp.md` §2). Item counts are only a rough guide.
2. Capacity of a wave and the forecast of every release in waves at P50 and P80: `sp.md` §3–4.
3. **One reserve**, from the token journal: the share of the limit that the classes «дизайн» and «вимоги» took in the
   last waves; no fixed percentages (owner, 2026-12-18, proposal 9). Defects and tech debt are taken from the same
   reserve (`defects-and-debt.md` §4).
4. A release is cut by user value (usable on its own), not by size; the «Хвиль» column is a forecast, not a limit.
   Split a release only when it has two independent user outcomes.

## 3. Order the releases

In this priority:

1. **Dependencies** — `--traceability` «Build sequence»; no release depends on a later one.
2. **External conditions** — legal entity, DPA/DPIA, lawyer answers, bank or aggregator contracts, cloud accounts,
   OCI Vault. A release that needs one goes after the track that delivers it; list the track separately with the
   latest release by which it must start. External checks (lawyer, DPA, pentest, crypto audit, store review) are
   gates of type В, not AC.
3. **Design** — a release whose screens change structure goes after the design release that defines them; a redesign
   goes early, before releases that add much UI. The designer redraws the prepared release's screens as proposals on
   top of current screenshots ([canvas-process.md](../../references/canvas-process.md) §3, rule 10).
4. **Value for the family** — what the family uses daily first.
5. **Risk** — security gates grow by release: internal reviews (local), ZAP + restore rehearsal + review of the
   deployed app (cloud), external pentest (before outside users), crypto audit (Vault).

## 4. Prepare the next release — stepwise

One release ahead (release N+1 while N is built), in a separate session, not the lead's. One step per row of §4a, in
its order; each step is a script or a group of read-only subagents, and its output is one table in
`releases-plan/<key>/NN-<step>.md` (scratchpad). A step does not start while the previous one has blocking findings.
Only the tables come back to the lead.

| # | Step (§4a row) | Who | Output |
|---|---|---|---|
| 1 | Goal and acceptance scenarios: the release card (STANDARD.md Г1), generated; goal (one sentence + 1–3 signs) and the 5–10 acceptance scenarios from UC/JRN (`release-acceptance.md` §1–2); the owner approves the goal and the scenarios | script, then owner | card + approval |
| 2 | «(FR n)»: every AC and EC of the release's views ends with «(FR n, …)»; the missing ones go into the sweep batch | script (`--release-ready`) | gap list |
| 3 | Quality: the release items (`--coverage-json` filtered to the release, «до розбору» with a proposed release, D1–D4 marks routed to an autotest, a gate of type В or a rewritten AC); `node tools/req-check/index.mjs --release <key>` green; the [агент] criteria of STANDARD.md Б and В; the decisions audit (`--check-decisions <base>` over the release's changes); fixes go into the release's `change-requirement` sweep PRs (plan-wave rows `<X>0`) | script, then read-only subagents | check report + sweep PRs |
| 4 | Owner questions: collected by §5, written to the register; no open П or Р for the key | lead, script | register rows |
| 5 | Design: every screen of the release has an approved board (STANDARD.md criterion 27) | script | board list |
| 6 | External conditions of `releases.md` «Зовнішні умови» met (a false one becomes a П or Р question) | lead | links or question IDs |

After step 6: the release's `change-requirement --move` batch (one per release, only after the PoC closes), then the tag
`req-baseline-<key>`. A release that has not passed §4a does not start; the next ready release goes first and the plan
says so. Point the authoring agents at [EXAMPLE.md](../../../docs/requirements/EXAMPLE.md) (reference requirement and
counter-examples).

## 4a. Before a release starts — DoR

Owner, 2026-12-18: «Погоджую DoR» ([log](../../../docs/decisions/log/2026-12-18-release-rules.md#dor-релізу); the
checklist format: [log](../../../docs/decisions/log/2026-12-18-release-start-checklist.md)). The release card has a
section `## Перед стартом` with one table `| № | Пункт | Стан | Доказ |`, the rows below in this order. «Стан» is
`так` (with a «Доказ»), `не стосується — <чому>`, or `ні`. A release has passed when every row is `так` or
`не стосується`; then CI sets the tag `req-baseline-<key>` (wave-16 R8; until it is merged, the lead sets it).

| № | Пункт | How it is checked |
|---|---|---|
| 1 | Власник затвердив мету і сценарії приймання | by hand; Доказ: the PR or decision log |
| 2 | Усі AC і EC мають «(FR n)» | script; Доказ: `авто`; a release with no views: `не стосується — немає зрізів` |
| 3 | Вимоги релізу проходять перевірки якості | script `req-check --release <key>`, blocks as each check is merged (R3–R7); until then Доказ: «PR вичищення #N злито» |
| 4 | Немає відкритих питань П і Р | script (register); Доказ: `авто` |
| 5 | Кожен екран має затверджену дошку | script, STANDARD.md criterion 27 (R6); until then Доказ: the board or its PR |
| 6 | Зовнішні умови виконано | by hand; Доказ: link or question ID |

Wave item DoR: `plan-wave` §3a. Release DoD: §7.4.

Checks: `node tools/req-check/index.mjs --release-ready <key>` reports each row and fails when a row says `так` but rows
2 or 4 are not true, or the table is malformed (CI runs it for every card with the table). The description check
blocks a PR with code (any file outside `docs/` and `design/`) created after the gate's start whose «Рядок плану»
names a wave of a release that has not passed or whose row 3 PR is not merged; the wave's release is the key after
«реліз» or «позначка» in its title.

Everything a script can check is a script (STANDARD.md, «Формат для скрипта»); an agent checks only the criteria marked
[агент] and the candidates a script flags.

## 5. Owner questions

The plan is not ready while it has functional questions only the owner can answer.

1. Collect them in §4 steps 1–3: behaviour the requirements do not define, missed cases, contradictions, choices with
   several reasonable product answers, scope and order decisions. Not technical choices the team makes (those are
   «Рішення ведучого», format: `pr-pipeline` «2. Owner»).
2. Before asking, check that the answer is not already in a «Рішення власника» line, `docs/decisions/` or another
   requirement.
3. Write each question **once** in the register, in the format stated there (types П / Р / Т / В / У, columns,
   status, `Q-NNN`, when **Р** and when **У**, which release). Sort by «потрібна до».
4. Ask in plain language, most important first: **П** for all releases; detailed questions only for the next one or
   two releases; batches of at most ~15.
5. Record each answer through `change-requirement` with the decision line and a log file in `docs/decisions/log/`;
   set the row's status. At a release's gate, **У** rows switch to «за замовчуванням»; **Р** rows take their items out
   of the wave; **П**, **Т**, **В** rows are listed in the release report.
6. The dashboard shows open questions by type and release, generated from the register by a script (no Claude tokens).

## 6. Write the plan

`docs/plans/releases.md` (Ukrainian): «Створено / Оновлено», source (`--coverage` run and date, SP price, capacity and
reserve), the release table `| № | Ключ | Реліз | Що входить | Пунктів (орієнтир) | SP | Хвиль (P50 / P80) |`, a
separate row «До розбору», «Що додається до DoD» per release (widths, dark theme, WCAG 2.2 AA, languages, limits,
security gates), «Зовнішні умови», «Кандидати після останнього релізу», «Питання власнику» (link to the register,
counts by type). Archive replaced plans (`docs/plans/archive/`) and mark replaced decisions «Замінено». One docs-only
PR, title `PRC-02: release plan <date>`, body from the template; before every push and every body change:

```
git fetch origin main
node tools/pr-rules/index.mjs local --title "<the PR title>" --body-file <scratchpad>/releases-plan/body.md
```

## 7. After the owner approves

1. **Before the PoC closes, no `--move`.** The PoC release takes as many waves as it needs. After it closes, the
   migration script (rule → release) runs once; then each release gets one `--move` batch during its own preparation
   (after §4 step 6). The release table in `00-general.md` is generated from the requirements, not edited by hand.
2. `plan-wave` takes the release. At the release's start, the tag `req-baseline-<key>` (§4a); changes after it:
   STANDARD.md Г2.
3. Every wave ends with the light tag `wave-N` and the wave report: `plan-wave` §7. GitHub Releases exist only for
   `release-<key>`; its notes cover the PRs since the previous `release-*` tag (the first release: from the start of
   history). `tools/wave-notes` (run by `.github/workflows/tag-notes.yml`) knows two tag families (`wave-N` ordered by
   N, `release-<key>` ordered by `releases.md`) and looks for the previous tag only in the same family. The version in
   `/health` and the web footer is `git describe --tags --match 'wave-*'` + SHA, computed by the build (CI step with
   `fetch-depth: 0`, passed as `WS_VERSION`), never by the app.
4. **Release close (DoD):** every AC has an autotest; the owner accepts by the scenarios (`release-acceptance.md` §3);
   no open S1, an open S2 only with the owner's permission (`defects-and-debt.md` §3); for `poc`, the NFR-18 PoC exit
   checklist («Перевірки перед запуском») stays its exit condition; tag `release-<key>` with a GitHub Release only after
   «так» on every scenario (the PoC exit is `release-poc`); STANDARD.md Г3: acceptance defects with their cause,
   requirement or code.
5. Re-plan when a release closes, when the SP price changes by more than 25 %, or when scope changes by more than one
   wave.
