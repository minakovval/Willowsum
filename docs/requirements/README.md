# Product requirements / Вимоги до продукту

**Створено:** 2026-11-01 · **Оновлено:** 2026-12-12

**English.** This folder is the single source of truth for Willowsum product requirements. It is a
versioned copy of the product specification: one file per requirement, plus
[00-general.md](00-general.md) with the product overview, releases, roles matrix, plan matrix, general
rules П-1…П-26, glossary and assumptions that apply to every requirement. Requirement IDs (for example
`BUD-03`, `AST-14a`) are stable: they are never renumbered or reused. Cite requirements by ID — start
branch names and PR titles with the ID (`BUD-03-safe-to-spend`, `BUD-03: safe-to-spend widget`).
A requirement changes only through a reviewed change to its file here, approved by the product owner.
Quality rules for requirements (attributes, criteria, DoR and DoD): [STANDARD.md](STANDARD.md); template
[TEMPLATE.md](TEMPLATE.md); reference requirement and counter-examples [EXAMPLE.md](EXAMPLE.md).

**Українською.** Ця папка — єдине джерело правди щодо вимог до продукту Willowsum. Кожна вимога
лежить в окремому файлі; [00-general.md](00-general.md) містить загальні положення (продукт, релізи,
ролі, плани, загальні правила П-1…П-26, глосарій, припущення), що діють для всіх вимог. Ідентифікатори
вимог стабільні й ніколи не змінюються. Посилайтеся на вимогу за ідентифікатором — з нього починаються
назва гілки і назва PR. Правила якості вимог (атрибути, критерії, DoR і DoD) — [STANDARD.md](STANDARD.md), шаблон —
[TEMPLATE.md](TEMPLATE.md), еталон і антиприклади — [EXAMPLE.md](EXAMPLE.md).

## Release slices and links

Owner decision of 2026-11-04; the process is requirement PRC-01, the change process PRC-02.

Requirements are being migrated, in batches, from one file per requirement to a **card plus release slices**:

| File | Contents |
| --- | --- |
| `bud/BUD-16.md` — card (the source) | Heading, «Реліз» line naming every slice's release, link header with «Зрізи» and «Модуль», purpose, table of slices; then `## Джерело зрізів` and the slice text with release tags. The card part has no functional requirements and no criteria |
| `bud/BUD-16.poc.md`, `BUD-16.poc-v2.md`, `BUD-16.mvp.md`, `BUD-16.v1-mobile.md`, `BUD-16.v1.md`, `BUD-16.v2.md` — slices (generated views) | One per release in which the requirement's scope changes. Heading `# BUD-16@PoC v2 · <title>`, the «згенеровано» header, `**Реліз:** PoC v2 · **Пріоритет:** S`, link header, then the full requirement text for that release |

Since 2026-11-12 (owner decision, PRC-01) the card of a migrated requirement is its **source**: one file
that also holds the text of every slice, each release-specific line tagged with its releases. The slice files
are **views generated** from it (see «Source and generated release views» below); they keep their paths and
their content, and are read exactly as before. Only the source is edited.

A slice ID is written `BUD-16@PoC`, `BUD-16@PoC v2`, `BUD-16@MVP`. Release order: PoC → PoC v2 → MVP →
v1-mobile → v1 → v2 («Сейф» is part of MVP). A slice is **complete for its release**: every functional
requirement, rule, state, permission and acceptance criterion that holds there, with no «У релізі …»
override blocks; a later slice restates what it keeps. A slice stays in effect until the requirement's
next slice. A slice exists for each release on the «Реліз» line, and also for a release from which
behaviour that the general rules exclude from earlier releases starts (П-25 and П-26 for PoC and PoC v2;
plan limits from v1).

**Migration map (owner, 2026-12-12).** The old slice values (PoC v2, MVP, v1-mobile, v1, v2) are to be renamed to the
release keys of `docs/plans/releases.md` in several PRs, without changing the text. The map «slice → key» is the data
file `docs/requirements/release-map.json` (decided slices, items that go to another key than their slice, open
slices); `node tools/req-check/index.mjs --release-map` counts it and checks it against the plan, and `--show`
prints the plan release of a slice. A slice with no decision is **open**: it is a question to the owner, not a default.
After `migrate-releases.mjs --write` the slices carry plan keys: an entry «ID@old value» then holds when the requirement has a
slice with the mapped key, so `--release-map` keeps passing. `migrate-releases.mjs` re-resolves every «Залежить від: ID@key» to the
slice in effect (`--reresolve-weak`: also a reference to a later slice) and maps the journeys' «Реліз етапу:» and `| Реліз |` rows.

**Link header.** Right after the «Реліз» line, one field per line, fields in this fixed order; values are
comma-separated IDs, `—` for an empty list:

```markdown
**Зв'язки**
- Розширює: BUD-16@PoC
- Залежить від: BUD-01@PoC, BUD-02@PoC v2, BUD-05@PoC v2
- Дизайн: S-121, S-125
- Спільні правила: П-10, П-17, П-24, DS-01
- Сценарії: UC-BUD-87, UC-BUD-88
- Модуль: budget
- Перевіряється: —
```

| Field | Values | Rule |
| --- | --- | --- |
| Розширює | the same requirement's previous slice | exactly the slice of the previous release in which the requirement has a slice; `—` for the first slice |
| Залежить від | slices of other requirements (`FIN-01@PoC`); a plain ID only for a requirement without a release | same or earlier release, and the slice in effect in this slice's release; no cycles |
| Дизайн | screen IDs from `docs/ux/screen-map.md` (`S-121`) and canvas board names (`PocPlanBudget`) | screens must exist; board names are checked for shape only |
| Спільні правила | `П-n` from 00-general.md; IDs of DS, CMP, GRID, CHT, ARC, NFR, CICD, PRC, L10N, SCR | must exist and start no later than the slice |
| Сценарії | use-case IDs from `docs/ux/use-cases` (`UC-BUD-87`) | must exist |
| Модуль | module names from the ARC-01 catalogue | at least one, except in the shared areas DS, CMP, GRID, CHT, ARC, NFR, CICD, PRC, L10N, SCR (may be `—`) |
| Перевіряється | repository paths of tests | must exist |

A card's link header has only «Зрізи» (its slices, in release order, matching the files) and «Модуль» (exactly the union of its slices' modules).

**Self-contained text.** Requirement IDs may appear only in the link header. The body of a card or a
slice stays self-contained: no other requirement IDs (the checker enforces it).

## Detail only the current release

Owner, 2026-11-16 (relayed from the audit session): «Агенти витрачають токени на читання - значить мають читати лише
ту версію, до якої відносяться», «Тексти інтерфейсу живуть у двох місцях - треба узгодженний сорс оф трус»
([log](../decisions/log/2026-11-16-owner-requirements-and-texts.md)). Рішення ведучого (2026-11-16; власник не
схвалював; same log): the rules below; why: agents read only what their release needs, and UI texts have one home.

- Full detail (FR, AC, EC, states) only for the **current release** (now PoC). A later release gets 1–2 sentences:
  what and why; no FR, AC, states or texts.
- A release is detailed when it becomes current, in one batch PR (`change-requirement`) before `plan-wave` plans its
  first wave.
- Details of later releases already written are not deleted or rewritten, only not maintained; where one
  contradicts the current release, mark it «переглянути при деталізації».
- Agents read only the view of their release; another release only through a direct link the task gives.
- **No UI texts in requirements.** A requirement states the behaviour and points to the screen or element
  («кнопка підтвердження на S-050 (текст — канва)»); for a legal or product text it says that such a text must exist
  and what it conveys. The wording lives on the canvas: `docs/design/ARTIFACTS.md`, «Тексти інтерфейсу: канва —
  єдине джерело». Texts already in requirements move to the canvas when a PR first touches their screen (no mass
  move).
- Until stages 1–3 are done, no new PoC requirement: `.claude/skills/pr-pipeline/SKILL.md` §2, «PoC requirements
  freeze».

## Source and generated release views

Owner decision of 2026-11-12 (PRC-01). A migrated requirement has **one source file**, `bud/BUD-16.md`. Its
release views `bud/BUD-16.poc.md`, `BUD-16.poc-v2.md`, … are generated from it by
`node tools/req-check/index.mjs --views` and committed. To implement a release, read only
that release's view (as before); to change a requirement, edit only the source and regenerate.

**Shape of the source.** The card part, unchanged (heading, «Реліз» line, «Зв'язки» with «Зрізи» and
«Модуль», purpose, table of slices), then a blank line, the fixed line `## Джерело зрізів`, then the
**slice text**: every line that any view has after its heading, merged once, with release tags.

```markdown
## Джерело зрізів

[лише PoC] **Реліз:** PoC · **Пріоритет:** S
[PoC v2] **Реліз:** PoC v2 · **Пріоритет:** S

**Зв'язки**
- [лише PoC] Розширює: —
- [PoC v2] Розширює: BUD-16@PoC
- [лише PoC] Залежить від: BUD-02@PoC
- [PoC v2] Залежить від: BUD-02@PoC v2, BUD-05@PoC v2
- Модуль: budget
…
**Функціональні вимоги**
#. [PoC] Пункт, що діє з PoC в усіх релізах.
#. [лише PoC] Пункт, що діє лише в PoC (у PoC v2 його прибрано або замінено).
#. [PoC v2] Нове формулювання того самого пункту з PoC v2.
| [PoC v2] Рядок таблиці | так |
[PoC v2]
```

**Release tags.** A tag is `[…]` at the start of a line's text: after the indentation and a list marker
(`1. `, `#. `, `- `), after the opening `| ` of a table row, or at the very start of any other line (a tagged
empty line is just `[PoC v2]`). One space after the tag belongs to the tag. Inside the brackets,
comma-separated terms:

| Term | Releases |
| --- | --- |
| `PoC v2` | PoC v2 and every later release |
| `PoC–MVP` | PoC to MVP, inclusive (en dash, no spaces) |
| `лише PoC` | PoC only |

Release order: PoC → PoC v2 → MVP → v1-mobile → v1 → v2. A line **without a tag** is in every view. The
view of release R holds every line whose tag includes R — tagged for R, or for an earlier release and not
ended before R — in source order, so an item tagged `[PoC]` stays in every later view until a tag ends it
(`[PoC–PoC v2]`, `[лише PoC]`) and a per-release variant replaces it. Rewording is two lines with adjacent
ranges, old then new; a renumbered item is one line.

**Numbering.** `#.` at the start of an item is numbered when the view is generated: the previous number of
the same list in that view plus one (1 first). A numbered line closes deeper lists; any other non-blank line
closes the lists at its indentation and deeper. Write an explicit number (`7. [MVP] …`) only where the view
needs a number that `#.` would not give; `#. ` is reserved and never appears in a view.

**Rules** (req-check, check 7):

- Every list item of the slice text (functional requirements, criteria, edge cases, any `1. `, `#. ` or
  `- ` line, also indented ones) carries a tag, also when it holds in every release (`[PoC]`); the field
  lines of the «Зв'язки» block are tagged only where they differ between releases. A continuation line
  is a line of its own and needs its own tag when its item has one.
- A tag must parse and select at least one view; the views are the releases in «Зрізи».
- Each view on disk must equal what the source generates (`view-stale`, `view-missing`, `view-extra`). A slice
  file whose line 2 is the «Згенеровано з» header but which no source generates (the source's
  `## Джерело зрізів` section was deleted or broken) is an error too (`view-orphan`).
  CI regenerates the views with the traceability files and fails on any difference.
- All other checks (structure, links, criteria, facts, self-containedness, `--impact`, traceability) read the
  generated views; a finding in a view points at the source line it came from, prefixed with the slice ID.

**Generated view.** Line 1 is the heading `# BUD-16@PoC v2 · <title>` (title from the card), line 2 the
header below, then the selected lines. Apart from line 2, a view is byte for byte the slice file it replaced.

```markdown
> Згенеровано з [BUD-16.md](BUD-16.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.
```

**Commands.**

| Command | What it does |
| --- | --- |
| `node tools/req-check/index.mjs --views` | Write every view from its source; remove view files a source no longer lists; then check |
| `node tools/req-check/index.mjs --convert <ID\|all>` | Turn a card and its slice files into a source; written only when every view round-trips byte for byte, otherwise the requirement keeps its card and slice files and is listed as an exception |
| `node tools/req-check/index.mjs --move <ID> --items FR4,AC5 --to "PoC v2" [--from PoC]` | Move items (numbered as in the `--from` view, default the first) so that they start in the target release: changes the tags of the item and its continuation lines, regenerates the views, prints the changed views, the dependents (`--impact` of each changed slice), the mentions of the items' «…» phrases elsewhere and any item now beside a variant of itself. It also warns about the items whose number changed in a view and every citation of such a number (`FR 15`, `AC 3`) in the same source and in tests and docs (`BUD-12@PoC FR 15`), and about the moved items' phrases still used in other items of the same source; fix each in the same PR. The target view must exist; add a new release by hand first («Зрізи», the card's «Реліз» line and table, the release and «Розширює» lines of the slice text) |
| `node tools/req-check/index.mjs --coverage` | Per-item and per-release coverage: tests named by item (`ACC-01 FR 12`, `UX-09@PoC AC7`, `BUD-16 EC2`; `item n` = FR, `criterion n` = AC) are mapped to items of the views. An item of a source is one source line, so a test of PoC FR 3 also covers that item in every later view that keeps the line, whatever its number there. An item is also covered when a covered item of the same requirement and kind has the same text apart from the number and the trailing «(FR n)» (a line split by release only because the FR number differs); a header line that ends in «:» is not. A plain ID means the release named for it elsewhere in the test file, else its first slice. Without a «Функціональні вимоги» label, FR n is item n of the first numbered list |
| `node tools/req-check/index.mjs --check-fingerprints [--require-fingerprints]` | Fail when an item's text changed since its fingerprint was written (see «Text fingerprints» below), naming the requirement, the item (at its source line), the tests in its view's «Перевіряється» and the tests that name it. Also fails on an entry for an item the views no longer have and on a malformed fingerprints file. An item without an entry is not an error; with `--require-fingerprints` an item a test names without one is (CI turns this on with the initial fingerprints, owner decision item 9) |
| `node tools/req-check/index.mjs --update-fingerprints <ID> [items…]` | After re-checking the tests and code against the text, rewrite `<ID>.fingerprints.json`. Items: `"PoC/FR 3"` (one view) or `FR3` (every view that has it), each written even when no test names it. Without items: every item a test names plus every item that already has an entry, so every changed item of the requirement is accepted at once; entries of items the views no longer have are removed. It prints the items whose text had changed and that it now marks re-checked: check that list against what you re-checked |

**Items that tests do not check** (owner decision 2026-12-03, SP standard,
[decision record](../decisions/log/2026-12-03-owner-sp-standard-and-tracking.md)). An item that no test checks
carries an italic note «*Не тестується (D1): причина. Рішення власника (…): …*» at the end of its first line (or
at its start, before its text). The type is D1, D2, D3 or D4 (the Step 0 decision records say which); the reason
is the note's first sentence and must not be empty. What req-check does with it:

- `--coverage`, `--coverage-json`, `--show` and the progress page do not count the item as covered or not covered:
  it leaves FR, AC and EC totals. `--coverage` adds a line per release, `PoC — не тестується: 3 (D1: 1, D2: 1, D4: 1)`,
  after the per-release table (whose rows keep their format) and a table «Items marked «не тестується»»;
  `--coverage-json` adds a list `untestable: [{release, total, byType}]` (the `releases` rows keep their shape); the traceability `coverage.md` adds the line
  `не тестується: N (…)` per release.
- `--check-mentions` fails on a test whose name cites such an item (rule `mention-untestable`): the marker and the
  test contradict each other; remove one of them.
- The plain check fails on a note without a type D1–D4, without the colon or without a reason, and on two such notes
  in one item (rule `untestable-marker`, at the source line).

A whole requirement that tests cannot check has the header line `**Пункти для тестів:** немає` instead (no items).

**Text fingerprints** (owner decision 2026-11-16, items 6–8). `<ID>.fingerprints.json` next to the source
`<ID>.md` (one file per requirement, so parallel branches rarely conflict) maps each item key to the hash of the
item's text when its tests and code were last checked against it:

```json
{
  "PoC/FR 2": "3f9c0a1b2c3d4e5f",
  "PoC/AC 1": "0a1b2c3d4e5f6a7b",
  "PoC v2/FR 2": "3f9c0a1b2c3d4e5f"
}
```

- Key: release and item label as in that view (`PoC/FR 3`, `PoC v2/AC 1`, `MVP/EC 2`); sorted by release (build
  order), kind (FR, AC, EC) and number; one item per line. The file is written only by `--update-fingerprints`;
  a hand-edited file out of this form fails the check.
- Value: the first 16 hex digits of the SHA-256 of the item's normalised text in the view: the item line and its
  indented continuation lines, without the list marker (`3. `, `- `), in Unicode NFC, every run of whitespace
  (line breaks and indentation included) read as one space, trimmed. Release tags are not in the views, so
  retagging a line changes nothing; a change of words, numbers or punctuation does. A renumbered item has a new
  key, so its old and new numbers both need a re-check.
- Only requirements with release views have fingerprints (plain, not yet migrated files are not checked).
- CI (job `requirements`) runs `--check-fingerprints --require-fingerprints`. A PR that changes a requirement's fingerprints needs the
  body section `## Why the tests and code still match` (the description check) unless, for each such
  requirement, a changed test or code file (under `apps/`, `packages/`, `tools/`, `infra/`, Markdown aside)
  names its ID in the diff; an unrelated code change does not count. A fingerprints file alone needs no owner
  decision.

**Rollback.** The last commit in the card plus slice files format is on branch
`claude/adoring-cray-feh4dh-requirements-format-v1` (5f563b03e90ef636e5aaab624b6ed5e2100d3efb). To roll back
and keep later edits: run `--views`, then for each source cut the card part back out (everything before the
blank line and `## Джерело зрізів`) and delete line 2 of each view; the views are then the slice files again,
edited by hand.

**Not yet migrated.** A file without a link header keeps working as before: it counts as one implicit
slice per release on its «Реліз» line, without links, shown as «не мігровано» in the matrix. Only
top-level segments create implicit slices: the line is split on `;` and `·` outside parentheses, and a
segment counts when it starts with a release (`MVP (…)`) or ends with one (`решта — MVP`). A release
named only inside parentheses (`PoC (…; push — v1-mobile)`) and «основа в архітектурі й моделі даних — PoC»
create no slice. Other slices may depend on these implicit slices.

**Traceability.** `node tools/req-check/index.mjs --traceability` writes `docs/traceability/`: `README.md`,
`matrix.md` (one row per slice), `release-<key>.md` per release (slices, Mermaid dependency graph, build
sequence in waves) and `coverage.md` (screens without a slice, slices without design, slices without
criteria). **Not committed** (owner, 2026-11-13): `docs/traceability/` and `docs/validation/req-check-report.md`
are git-ignored. CI (job `requirements`) generates both on every PR and fails when generation fails or finds
errors; the views stay committed and CI fails when they differ from their sources. To read the matrix or the
report without a checkout, open the latest run of the workflow «Requirements traceability» on `main`
(`.github/workflows/requirements-traceability.yml`, after every merge): its summary shows the report and the
PoC build sequence, and its artifact `traceability` holds every file. In a checkout, generate them on demand:
`node tools/req-check/index.mjs --quiet --traceability --report docs/validation/req-check-report.md`.
`--impact` does not need them: it computes dependents from the sources each time.
One slice at a glance: `node tools/req-check/index.mjs --show BUD-16@PoC` prints its view, its dependencies (direct,
transitive and dependents), the decisions in `docs/decisions/` that cite it and its coverage line.
Run locally before pushing: `node --test tools/req-check`, `node tools/req-check/index.mjs --views` (0 errors)
and `node tools/req-check/index.mjs --check-mentions` (a test named by an item its view does not have, e.g.
`CICD-06@PoC AC3` where the view has only FR 1–3, fails CI with its file and line; name a table criterion by its
words, «criterion «CSP без небезпечних джерел»»; a fixture line in the checker's own tests carries the marker
`req-check-ignore-mention`), and `node tools/req-check/index.mjs --check-fingerprints` (an item whose text changed
since its fingerprint; see «Text fingerprints»).
CI jobs: `requirements` (these checks, and the trailers of every agent commit in the PR: `node tools/pr-rules/commit-trailers.mjs origin/main HEAD`, AGENTS.md «Process» item 4), `traceability` (PR title starts with a requirement ID), `web`, `secrets`,
`security`, `local-env`, `api`, `infra`, `e2e`.

**Change process (PRC-02).** Edit only sources: move scope between releases with `--move`, reword in the
source, then regenerate the views with `--views` (never edit or hand-merge a view). Before changing a
requirement, a slice, a screen, a canvas board or a shared rule, run `node tools/req-check/index.mjs --impact <ID | slice | S-id | board | П-n | UC-id | module>`:
it lists every dependent slice transitively, with the files, screens, use cases, docs/ux mentions,
tests and modules to update. Update dependent slices in the same PR or list each one in the PR body as
follow-up with an issue; regenerate the traceability files and the report; record the owner's decision
in the PR body and in the decision log (`docs/decisions/`). Scope the owner removes from PoC moves to
PoC v2. Merge conditions are those of AGENTS.md step 7:

- CI green on the latest commit and «Ready» from a review in a separate session; changes to auth,
  permissions, encryption, money calculations, database schema, pipeline or infrastructure also need a
  separate security review;
- PRs that change requirements, AGENTS.md or skills: the PR body records the owner's decision;
- PRs that act on the cloud or production — applying infrastructure, deploying or releasing to
  production, or changing the workflows that do this or their trust settings (OIDC trust, production
  secrets store) or production DNS: only after the owner comments approval on that PR from their own GitHub
  account. Infrastructure code without apply, CI checks and the local environment need no such comment;
- no merge while the owner has said «stop» or has an open question on the PR;
- production releases and production actions need the owner's approval; never push to `main` directly.

When these hold, the authoring agent merges without asking the owner again.

Each module folder has a `README.md` with the module intro and a table of its requirements
(ID, title, release, priority). Text from a specification tab that is not part of any single
requirement is kept in the README of that module.

## Modules (442 requirements)

| Code | Folder | Scope | Requirements | Release mix |
| --- | --- | --- | --- | --- |
| ACC | [acc/](acc/README.md) | Account, sign-in, 2FA, sessions, profile, household space, roles, scope, audit log | 12 | poc 5, accounts 1, family 4, mobile-apps 2 |
| SUB | [sub/](sub/README.md) | Plans, entitlements, subscription lifecycle, billing and payments | 8 | family 3, beta 1, billing 3, advisors 1 |
| ADM | [adm/](adm/README.md) | Platform admin panel: feature catalogue, plan x feature matrix, versions, staff | 9 | admin 5, billing 4 |
| AST | [ast/](ast/README.md) | Physical assets, liabilities and collateral, lots, locations, groups, media | 17 | family 2, capital-1 5, capital-2 9, capital-6 1 |
| VAL | [val/](val/README.md) | Valuation: observations, current-value policy, FX, ownership shares, net worth, map | 11 | poc 2, family 1, capital-1 6, capital-2 2 |
| FIN | [fin/](fin/README.md) | Accounts, bank aggregation, transactions, journal, recurring payments | 19 | poc 4, accounts 1, family 3, capital-3 3, capital-4 1, capital-5 2, aggregators 1, capital-6 3, planning 1 |
| INV | [inv/](inv/README.md) | Investment instruments, prices and FX service, cost basis | 3 | accounts 1, capital-3 2 |
| CRY | [cry/](cry/README.md) | Crypto exchange journals and wallet/exchange/bank transfer pairing | 2 | capital-5 2 |
| BUD | [bud/](bud/README.md) | Budget, categories, safe-to-spend, savings goals, spending reports | 21 | poc 15, cloud 1, budget 3, family 2 |
| FCS | [fcs/](fcs/README.md) | Forecasts: period spending forecast, pace check and warnings, pace and forecast chart | 3 | budget 3 |
| DOC | [doc/](doc/README.md) | Document storage, document types, expiry dates and links, OCR migration | 3 | capital-4 3 |
| INS | [ins/](ins/README.md) | Insurance policies, coverage analysis and insurance schedule | 2 | capital-4 2 |
| NOT | [not/](not/README.md) | Reminders, notifications and notification triggers | 2 | family 1, mobile-apps 1 |
| DAT | [dat/](dat/README.md) | Universal list, global search, bulk actions, shared data rules | 5 | poc 3, family 2 |
| SUP | [sup/](sup/README.md) | Support and help centre | 1 | accounts 1 |
| RPT | [rpt/](rpt/README.md) | Standard reports and report schedules | 2 | capital-1 1, reports-2 1 |
| IMP | [imp/](imp/README.md) | File import engine: uploads, batches, multi-currency events, pairing, recipes | 19 | poc 15, main-flows 1, import 3 |
| UX | [ux/](ux/README.md) | Onboarding, complexity levels, navigation, home screen, hide amounts, personalisation | 9 | poc 1, family 4, beta 1, web-2 2, reports-2 1 |
| PLT | [plt/](plt/README.md) | Widgets, quick actions and other platforms | 2 | mobile-apps 2 |
| GRID | [grid/](grid/README.md) | Layout grid, navigation shell and page templates | 8 | poc 5, admin 1, family 1, capital-1 1 |
| WGT | [wgt/](wgt/README.md) | Home widgets: widget framework, registry, edit mode, one file per widget | 25 | family 3, capital-1 19, capital-2 2, capital-3 1 |
| CHT | [cht/](cht/README.md) | Charts: reusable chart components (time series, spending vs budget, composition) | 4 | poc 2, accounts 1, capital-1 1 |
| L10N | [l10n/](l10n/README.md) | Localisation framework and translations | 2 | family 1, languages 1 |
| LEG | [leg/](leg/README.md) | Legal documents, consent and in-app privacy settings | 1 | family 1 |
| VLT | [vlt/](vlt/README.md) | Personal documents vault: categories, encryption classes, sharing, emergency access | 21 | vault 18, mobile-apps 3 |
| AI | [ai/](ai/README.md) | AI assistant, explanations and document parsing | 4 | ai 3, doc-ai 1 |
| INT | [int/](int/README.md) | Open data access (API) | 1 | open-api 1 |
| PLN | [pln/](pln/README.md) | Long-term forecast, retirement modelling, estate planning | 3 | planning 3 |
| ADV | [adv/](adv/README.md) | Financial adviser workspace (B2B) | 7 | advisors 7 |
| NFR | [nfr/](nfr/README.md) | Non-functional requirements: security, compliance, availability, performance, DoD | 19 | poc 15, cloud 2, accounts 1, mobile-apps 1 |
| DS | [ds/](ds/README.md) | Design system foundations: principles, brand, tokens, charts, status dictionary | 24 | poc 16, accounts 1, ui-base 1, ds 1, family 1, web-mobile 1, capital-1 2, beta 1 |
| CMP | [cmp/](cmp/README.md) | UI components (one requirement per component) | 78 | poc 40, accounts 4, import 1, ui-base 4, family 4, web-mobile 1, capital-1 17, capital-2 1, capital-3 3, beta 2, billing 1 |
| FLW | [flw/](flw/README.md) | End-to-end user flows | 58 | poc 11, accounts 1, import 2, budget 2, family 4, capital-1 6, capital-2 2, capital-3 1, capital-4 2, capital-5 1, beta 3, billing 4, vault 8, mobile-apps 1, vault-2 1, ai 1, capital-6 1, advisors 3, planning 2, doc-ai 1, open-api 1 |
| JRN | [jrn/](jrn/README.md) | User journeys | 9 | poc 2, capital-4 1, beta 1, vault 1, mobile-apps 1, advisors 1, n/a 2 |
| SCR | [scr/](scr/README.md) | Screen inventory and screen rules | 2 | n/a 2 |
| ARC | [arc/](arc/README.md) | Architecture requirements | 11 | poc 9, cloud 1, accounts 1 |
| CICD | [cicd/](cicd/README.md) | CI/CD and operations requirements | 12 | poc 6, cloud 5, mobile-apps 1 |
| PRC | [prc/](prc/README.md) | Engineering and delivery process: requirement process (release slices, links, traceability), change process and impact analysis | 2 | poc 2 |
| ANL | [anl/](anl/README.md) | Product analytics: local action counters, consented events with the action type only, owner panel, funnels, retention | 1 | analytics 1 |

## Folders

- [acc/](acc/README.md)
- [sub/](sub/README.md)
- [adm/](adm/README.md)
- [ast/](ast/README.md)
- [val/](val/README.md)
- [fin/](fin/README.md)
- [inv/](inv/README.md)
- [cry/](cry/README.md)
- [bud/](bud/README.md)
- [fcs/](fcs/README.md)
- [doc/](doc/README.md)
- [ins/](ins/README.md)
- [not/](not/README.md)
- [dat/](dat/README.md)
- [sup/](sup/README.md)
- [rpt/](rpt/README.md)
- [imp/](imp/README.md)
- [ux/](ux/README.md)
- [plt/](plt/README.md)
- [grid/](grid/README.md)
- [wgt/](wgt/README.md)
- [cht/](cht/README.md)
- [l10n/](l10n/README.md)
- [leg/](leg/README.md)
- [vlt/](vlt/README.md)
- [ai/](ai/README.md)
- [int/](int/README.md)
- [pln/](pln/README.md)
- [adv/](adv/README.md)
- [nfr/](nfr/README.md)
- [ds/](ds/README.md)
- [cmp/](cmp/README.md)
- [flw/](flw/README.md)
- [jrn/](jrn/README.md)
- [scr/](scr/README.md)
- [arc/](arc/README.md)
- [cicd/](cicd/README.md)
- [prc/](prc/README.md)
- [anl/](anl/README.md)
