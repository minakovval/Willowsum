---
name: plan-release
description: Plan or re-plan Willowsum releases (релізи; formerly «етапи») and prepare the next release — count the uncovered requirement items per release in story points, order releases by dependencies, design, legal and external prerequisites, run the stepwise release preparation (script → agents → script, one table per step), collect the owner's functional questions in the register, and write `docs/plans/releases.md`, the release card and, after the PoC closes, the release's `change-requirement --move` batch. Use when the owner asks to (re)plan releases, when a release closes and the next one needs preparation, or when the remaining scope changes by more than one wave.
---

# Plan and prepare releases (lead)

**Створено:** 2026-12-03 · **Оновлено:** 2026-12-18

A **release** (реліз) is the unit of planning: a usable increment with a stable latin key (`poc`,
`accounts`, `import`, `ds`, `screens`, `budget`, `family`, `cloud`, `web-mobile`, `capital-1`…`capital-5`,
`analytics`, `beta`, `aggregators`, `billing`, `vault`, `mobile-apps`), a measurable exit condition, its own DoR and DoD,
and git tags. The number is order only; the key is the identifier. Order, number and name live in
`docs/plans/releases.md`; `req-check` (`releaseIndex`) and `tools/wave-notes` read the order from it, and a key
missing from it is an error. The Vault (`VLT-*`) is the release `vault`, after `billing` (owner decision 2026-11-16,
`docs/decisions/log/2026-11-16-modules-scale-vault-languages.md`), kept as an optional release before `mobile-apps`
(owner, 2026-12-03, Q-001). Owner, 2026-12-03: «етап» is renamed to «реліз» in all current
texts, file names, flags and tags; historical data keeps «етап» (journals, `poc-wave-1…3`, decision logs) and
the journeys keep «етап шляху».
A **wave** (`plan-wave`) is the plan of PRs for one weekly limit (reset Thursday to reset Thursday). Waves are
named `wave-N`, numbered continuously and independent of releases: a release takes as many waves as it needs, and
a wave may close one release and start the next. **Rule (owner, 2026-12-11,
[log](../../../docs/decisions/log/2026-12-11-owner-release-waves.md)):** every release has at least one wave file
(`docs/plans/wave-N.md`), even if it takes a single wave. Lead's implementation (not the owner's words): the release card's
rows are delivered through wave rows, the card links its wave file, and a PR body names its row as «Рядок плану: wave-N.md …». In a wave plan, row groups are called «група» (not «етап» or «реліз»).

You plan; you change requirements only through `change-requirement`, never code. Planning runs on the
planning model (same rule as `plan-wave`). The plan needs the owner's approval.

Not in `req-check` yet: `--release <key>`, `--debt`, `--changed-since`. Until a tool PR adds them, the step that
names one runs a scratchpad script over `--coverage-json` and the release says so in its card.

Single sources — link, never restate:
- the requirement standard `docs/requirements/STANDARD.md` (attributes А, quality Б, gates В, process Г,
  item / release DoR and DoD);
- story points `docs/process/sp.md` (what an SP is, the formula, the blind estimate, SP price, forecast);
- the owner question register `docs/plans/owner-questions-later.md`;
- release goal, acceptance scenarios, the acceptance pass and its data `docs/process/release-acceptance.md`;
- defects, severity S1–S3, tech debt, wave reserves `docs/process/defects-and-debt.md`;
- NFR-18 (security gates), NFR-07 + GRID-00 (widths).

Input: `main`, the token journal, the owner's latest decisions (`docs/decisions/`).
Output: `docs/plans/releases.md`; the release card of the next release (standard, Г1); new rows in the question
register; after the owner approves (and only after the PoC closes), the release's `--move` batch PR and the tag
`req-baseline-<key>`.

## 1. Count what is left

1. `node tools/req-check/index.mjs --coverage-json <scratchpad>/releases-plan/coverage.json` → uncovered items (FR, AC and EC lines).
2. Count **net-new** items only: an item belongs to the first release in which its coverage key appears. Never
   sum slice views: they are cumulative and double-count.
3. Items marked «до розбору» (release not clear yet) are counted in a separate row, never in a release's volume.
4. Items marked «не тестується» (D1–D4) are counted separately until their release's debt review (step 3.1).
5. Keep the script and its output in the scratchpad (`releases-plan/`), not in the repo.

## 2. Capacity and release size

1. Volume is in **story points** (`docs/process/sp.md`). Each planned row gets a blind P10/P50/P90 estimate
   before it starts; the estimate is frozen. Item counts are only a rough guide.
2. Capacity of a wave = SP per weekly limit, from the SP price (tokens ÷ SP, rolling 20–40 PRs, by PR class
   and author model) and the limit. Forecast every release in waves at P50 and P80.
3. Reserve 25–30 % of the limit for preparation (design on the canvas, `change-requirement` batches,
   owner clarifications); ≈ 35 % while a redesign is being prepared; ≈ 10 % of a wave for the requirement
   debt review (step 3.1). Journal classes «дизайн» and «вимоги» record preparation cost; use them to correct
   the reserve. Each wave also keeps the defect and tech-debt reserves (`defects-and-debt.md` §4).
4. A release is cut by user value (usable on its own), not by size. The «Хвиль» column of the plan is a
   forecast, not a limit. Split a release only when it has two independent user outcomes.

## 3. Order the releases

Order by, in this priority:

1. **Dependencies** — `--traceability` «Build sequence»; no release depends on a later one.
2. **External conditions** — legal entity, DPA/DPIA, lawyer answers, bank or aggregator contracts, cloud
   accounts, OCI Vault. A release that needs one goes after the track that delivers it; list the track separately
   with the latest release by which it must start. External checks (lawyer, DPA, pentest, crypto audit, store
   review) are gates of type В, not AC.
3. **Design** — a release whose screens change structure goes after the design release that defines them; a
   redesign goes early, before the releases that add much UI. The designer redraws the screens of the prepared release as
   proposals on top of current screenshots ([canvas-process.md](../../references/canvas-process.md) §3, rule 10).
4. **Value for the family** — what the owner's family uses daily comes first.
5. **Risk** — security gates grow by release: internal reviews (local), ZAP + restore rehearsal + review of
   the deployed app (cloud), external pentest (before outside users), crypto audit (Vault).

### 3.1 Requirement debt

Requirements already implemented are re-read spread over the releases, not in one pass: `req-check --debt`
lists them; critical ones by release `cloud`, the rest by release `beta`. Each release's preparation takes
its share. The D1–D4 «не тестується» marks of a release are resolved in that review: a script routes each to an
autotest, a gate of type В, or a rewritten AC.

## 4. Prepare the next release — stepwise

Preparation runs one release ahead: while release N is built, release N+1 is prepared. It runs in a separate
session, not the lead's. Each step is a script or a group of read-only subagents; its output is one table in
the scratchpad (`releases-plan/<key>/NN-<step>.md`). A step does not start while the previous one has blocking
findings. Only the tables come back to the lead.

| # | Step | Who | Output |
|---|---|---|---|
| 1 | Release items: `--coverage-json` filtered to the release, the «до розбору» items with a proposed release, the release's debt (3.1), its D1–D4 marks | script | items table |
| 2 | Attributes А1–А12 of the standard for every item | subagents, one per requirement group | findings H / M / L with file:line |
| 3 | `node tools/req-check/index.mjs --release <key>` green: form, links, facts, vague words, FR without AC, open-question markers, screen without board, dependency on a later release, «до розбору» | script | check report |
| 4 | Quality Б and gates В, and the release as a whole: 3–8 user scenarios from the exit condition, every step linked to a requirement of this or an earlier release; every screen-map row has requirements and every board element an AC; the cross-cutting table («Наскрізні аспекти») without empty cells; every item in exactly one release; every external condition checked (a false one becomes a П or Р question) | subagents | findings table |
| 5 | Two readings (Б3): two independent agents write the expected result of every AC in the sample — critical, high risk, and 20 % of the rest; a divergence is an ambiguity finding, High | two subagents in separate sessions | divergence table |
| 6 | Release card (Г1), generated: goal (one sentence + 1–3 signs) and exit condition, scenarios, the 5–10 acceptance scenarios from UC/JRN (`release-acceptance.md` §1–2), what the family sees new, M / S / C counts, volume in SP and the forecast in waves (P50 / P80), questions by type, «до розбору» items, medium and high risks, external conditions, the owner's acceptance steps, changes against the previous plan | script | release card |
| 7 | The owner approves the card (with the goal and the acceptance scenarios) and the fixes batch | owner | approval |
| 3a | Requirements audit of the release's items: every «Рішення власника» in `docs/decisions/log/` that names one of them is in the requirement text, links a follow-up or says «без змін вимоги» (`node tools/req-check/index.mjs --check-decisions <base>` over the release's changes) | script | audit report |
| 8 | After approval: the release's `change-requirement --move` batch (one per release, only after the PoC closes), then the tag `req-baseline-<key>` | lead via `change-requirement` | PR + tag |

Fixes found in steps 2–5 go into one `change-requirement` batch, approved together with the card.
A release that has not passed §4a does not start; the next ready release goes first and the plan says so.

The standard is rolled out by pilot (Г4): release `accounts` first, then calibrated, then each release during
its own preparation, never all requirements at once. Keep one reference requirement and 3–5 counter-examples
(Д5) and point the authoring agents at them.

## 4a. Before a release starts — checklist

Owner, 2026-12-18 ([log](../../../docs/decisions/log/2026-12-18-release-start-checklist.md)). The release card has a
section `## Перед стартом` with one table `| № | Пункт | Стан | Доказ |`, the rows below in this order. «Стан» is
`так` (with a «Доказ»), `не стосується — <чому>`, or `ні`. A release has passed when every row is `так` or
`не стосується`; then tag `req-baseline-<key>` (§7.2).

1. **Картка затверджена** — steps 1–7 of §4 green, no High; the owner approved the card. Доказ: the PR or decision log.
2. **AC і EC з «(FR n)»** — every AC and EC of the release's views (`*.<key>.md`) ends with «(FR n, …)»
   (STANDARD.md criterion 8). Added by `change-requirement`, one release per PR, at most one sweep PR a day.
   Доказ: `авто`. A release with no views: `не стосується — немає зрізів`.
3. **Вичищення вимог злито** — the release's `change-requirement` sweep PRs (wave rows `<X>0`; main-flows has
   G0а–G0в) removed the contradictions between the release's slices, cards and canvas boards, or listed them as owner
   questions; they carry the fixes of steps 2–5 and the 3a audit. Доказ: every `#N`, merged.
4. **Питання власнику** — no `відкрите` row of type П or Р for the key in the register; У rows are «за замовчуванням».
   Доказ: `авто`.
5. **Дизайн** — the boards of every new or changed screen are approved on the canvas. Доказ: the board or its PR.
6. **Юридичне і зовнішнє** — every condition of `releases.md` «Зовнішні умови» needed before the start is met (type В
   may wait for the tag; list them). Доказ: link or question ID.

Checks: `node tools/req-check/index.mjs --release-ready <key>` reports each row and fails when a row says `так` but rows
2 or 4 are not true, or the table is malformed (CI runs it for every card with the table). The description check
blocks a PR with code (any file outside `docs/` and `design/`) created after the gate's start whose «Рядок плану»
names a wave of a release that has not passed or whose row 3 PR is not merged; the wave's release is the key after
«реліз» or «позначка» in its title.

Everything a script can check is a script: formatting conventions (AC/EC with «(FR n)», EC category tags,
the «Права / Дані / Скасування / Безпека» lines, the glossary's «не вживати», board element IDs, requirement
IDs in UC/JRN steps). An agent checks only meaning that no script can, and the candidates a script flags.

## 5. Owner questions

The plan is not ready while it has functional questions only the owner can answer.

1. Collect them in steps 2–5: behaviour the requirements do not define, cases they miss, contradictions,
   choices with several reasonable product answers, scope and order decisions. Not: technical choices the team
   makes (record those as «Рішення ведучого», format in `pr-pipeline` «2. Owner»).
2. Before asking, check that the answer is not already in a «Рішення власника» line, `docs/decisions/` or
   another requirement.
3. Write each question **once** in the register (owner, 2026-11-14: questions are recorded once and raised when
   they become relevant, not repeated in chat). Register format (owner, 2026-12-03, replaces 2026-11-15): rows
   are never deleted, each has a status; columns «Тип», «Реліз» (key), «Потрібна до» (replaces «Коли
   поставити»); IDs `Q-NNN`, never reused. Types:

   | Тип | Блокує | Потрібна до | Якщо відповіді немає |
   |---|---|---|---|
   | **П** планування | Межі, порядок, обсяг релізів | Затвердження плану релізів | План не затверджується |
   | **Р** розробку | DoR пунктів: вимогу чи борд не завершити | Старт релізу | Пункти не входять у хвилю; реліз іде без них або зсувається |
   | **Т** приймання | DoD: еталонні значення, пороги, перевірка на реальних даних | Закриття релізу | Реліз не закривається |
   | **В** випуск | Зовнішнє: юридичне, договори, акаунти, аудит | Тег `release-<ключ>` або вихід до нових користувачів | Реліз зроблено, але не випущено |
   | **У** уточнююче | Нічого | Старт релізу | Діє рекомендація; записується як «Рішення ведучого» (формат — `pr-pipeline` «2. Owner»), власник може змінити пізніше через `change-requirement` |

   A row: `Q-NNN`, type, release key, requirement IDs with line, the question, why it matters, options with the
   recommendation (the default for **У**), «потрібна до», status (відкрите / відповідь / за замовчуванням /
   зняте). **Р** when a wrong guess is expensive to undo (data model, money, permissions, privacy,
   contradictions); **У** when it is cheap (texts, thresholds, defaults, layout). A question about a later
   release's items gets that later release. Sort by «потрібна до».
4. Ask in plain language, most important first: **П** for all releases; detailed questions only for the next
   one or two releases; batches of at most ~15.
5. Record each answer through `change-requirement` with the decision line and a log file in
   `docs/decisions/log/`; set the row's status. When a release's gate comes, **У** rows switch to «за
   замовчуванням»; **Р** rows take their items out of the wave; **П**, **Т**, **В** rows are listed in the
   release report.
6. The dashboard shows open questions by type and release, generated from the register by a script (no Claude
   tokens).

## 6. Write the plan

`docs/plans/releases.md` (Ukrainian): «Створено / Оновлено», source (`--coverage` run and date, SP price,
capacity and reserve), the release table `| № | Ключ | Реліз | Що входить | Пунктів (орієнтир) | SP | Хвиль (P50 / P80) |`, a
separate row «До розбору», «Що додається до DoD» per release (widths, dark theme, WCAG 2.2 AA, languages,
limits, security gates), «Зовнішні умови», «Кандидати після останнього релізу», «Питання власнику» (link to
the register, counts by type). Archive replaced plans (`docs/plans/archive/`) and mark replaced decisions
«Замінено». One docs-only PR, title `PRC-02: release plan <date>`, body from the template; before every push and
every body change:

```
git fetch origin main
node tools/pr-rules/index.mjs local --title "<the PR title>" --body-file <scratchpad>/releases-plan/body.md
```

## 7. After the owner approves

1. **Before the PoC closes, no `--move`.** The PoC release takes as many waves as it needs. After it closes,
   the migration script (rule → release) runs once; from then on each release gets one `--move` batch during its
   own preparation (step 4.8). The release table in `00-general.md` is generated from the requirements, not
   edited by hand.
2. `plan-wave` takes the release. At the release's start, tag `req-baseline-<key>`; after that a change to an item
   of the release needs `--impact`, the owner's approval for M or critical items, and the mark «змінено після
   старту» (Г2); `req-check --changed-since req-baseline-<key>` counts them. Target: at most 5 % of the
   release's items changed after the baseline (owner, 2026-12-03).
3. Every wave ends with a light tag `wave-N` (no GitHub Release; the owner or the lead on the owner's decision sets
   tags, other agents never do) and the wave report (sections and order: `plan-wave` §7) with notes generated
   from PR titles grouped by requirement ID. GitHub Releases exist only for
   `release-<key>`; its notes cover the PRs since the previous `release-*` tag (the first release: from the start
   of history). `tools/wave-notes` (run by `.github/workflows/tag-notes.yml`) knows two tag families (`wave-N` ordered by N, `release-<key>` ordered by
   `releases.md`) and looks for the previous tag only in the same family. The version in `/health` and the web
   footer is `git describe --tags --match 'wave-*'` + SHA, computed by the build (CI step with `fetch-depth: 0`,
   passed as `WS_VERSION`), never by the app. There are no `poc-*` tags (owner, 2026-12-03): wave 2 closes with
   `wave-2`, and wave numbering continues: the next plan is `docs/plans/wave-4.md`.
4. **Release close:** DoD green (every AC has an autotest); for `poc`, the NFR-18 PoC exit checklist («Перевірки
   перед запуском») stays its exit condition; the owner's acceptance — the only exception to «no manual
   checks», run by `release-acceptance.md` §3 (agent in the browser, then the owner «так / ні, бо…»); no open S1,
   an open S2 only with the owner's permission (`defects-and-debt.md` §3); tag `release-<key>` with a GitHub Release
   only after «так» on every scenario (the PoC exit is `release-poc`; wave 3 is `wave-3`); requirements retro
   (Г3): every defect found gets a cause (requirement or code) and, for requirements, the criterion that should
   have caught it; report the share of items changed after the baseline. A criterion that misses twice is
   strengthened in the standard. 2–4 weeks after the tag, the goal survey «так / частково / ні» and its summary
   in the release report (`release-acceptance.md` §1).
5. Re-plan when a release closes, when the SP price changes by more than 25 %, or when scope changes by more
   than one wave.
