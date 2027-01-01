<!-- Створено: 2026-11-01 · Оновлено: 2027-01-01 -->
<!-- Documents-only PR (Markdown, images, docs logs): delete everything below and write one or two sentences; for
     requirements or rules also the line `Рішення власника (YYYY-MM-DD): …`. -->

## Requirement

<!-- The PR title starts with the requirement ID, e.g. `BUD-03: safe-to-spend widget`. Link the release view you built
     from, e.g. docs/requirements/bud/BUD-03.poc.md (not migrated yet: its one file). One requirement (or one small
     group) per PR. Rules: AGENTS.md. -->

## Owner decision

<!-- For changes to requirements, AGENTS.md or skills: a line `Рішення власника (YYYY-MM-DD): …` (CI checks it) with the decision this PR implements (date, quote,
     link) — also recorded in docs/decisions/. Small details decided by the lead: list them here. -->

## Impact (requirement changes)

<!-- Output of `node tools/req-check/index.mjs --impact <ID>`: dependent slices updated here or follow-up issues; for
     `--move`, its warnings and what was done. Run `--views`, `--check-mentions` and `node --test tools/req-check`.
     Before pushing or setting this body: `node tools/pr-rules/index.mjs local --title "<title>" --body-file <body>`. -->

## Acceptance criteria covered

<!-- Each criterion / edge case number from the release view → the test that covers it (tests named by item,
     e.g. `BUD-03@PoC AC2`, so `node tools/req-check/index.mjs --coverage` maps them).
     If the requirement is split across PRs, say which criteria are left. -->

## Size estimate (SP)

<!-- One line, estimated before the work: `SP: <N> (P10 <a> · P50 <b> · P90 <c> рядків)` — whole numbers,
     SP ∈ {1, 2, 3, 5, 8, 13, 21, 34}, 0 < a ≤ b ≤ c (docs/process/sp.md). From a plan row: the row's blind estimate.
     Not a code span, not inside a comment.
     Before any work (PRs from 2026-12-27): `git commit --allow-empty` with this `SP:` line in the message. -->

<!-- One line `Вид роботи: <value>`: `робота` (a requirement, screen or feature), `дефект` (a bug, broken check or
     flaky test), `накладні` (process, pipeline, tools, plans, reports), `зміна обсягу` (moves or rewrites requirements).
     Not a code span, not inside a comment. -->

<!-- Every PR created from 2026-12-19 (АН-2, АН-3; `tools/pr-rules/lib/direction-line.mjs`), three lines, not in a comment or code span:
     `Напрям: <name>` — one of the 17 PR directions of docs/process/directions.json, equal to the direction of ≥ 60 % of the
     counted lines of the files (tests, generated and companion files are not counted); a folder without a direction fails;
     `Рядок плану: wave-N.md №R` or `Рядок плану: поза планом` (a code PR of a wave whose release has not passed «Перед стартом», plan-release §4a, fails);
     optional `PR-продовження: #N` — the PR this one continues (it must exist).
     The label `size-exception` counts only from the owner: by his hand, or from the lead with `Рішення власника (YYYY-MM-DD): … size-exception …`. -->

## New dependencies

<!-- NFR-15 FR 22: each dependency this PR adds (read from the pnpm-lock.yaml and package.json diff; workspace
     packages do not count), one line each: `name` — why it is needed and why an existing dependency or a few lines
     of our own code do not do (at least 20 characters), or a link to the architecture decision. A new external
     service (its row in docs/ops/integrations.md): why it is needed, here too. A new dependency or service
     without its line fails the description check. No new dependency: leave this section empty or delete it. -->

## How it was tested

<!-- An existing test removed, skipped or changed in a light PR: CI warns (CICD-02 п. 2) unless the body has one line, not
     in a comment or code: `Змінені тести: <requirement ID> — <reason, at least 20 characters>`. -->

- [ ] One automated test per acceptance criterion and edge case
- [ ] Permission tests for every role and a scoped member (if data access changed)
- [ ] Entitlement check with the requirement's feature key (if it has plan limits)
- [ ] Empty / loading / error states; widths 390, 768, 1280 px (PoC and PoC v2: 1280 only, light theme); uk and en strings
- [ ] Screen or shared UI component changed: 1280 px Playwright screenshot with long names/texts — path: `<path>` and a short description below; not a screen PR: «n/a» (owner, 2026-11-19; `.claude/skills/screen-from-canvas/SKILL.md` §6)

## Sensitive areas touched

- [ ] Auth / permissions / encryption / money / import / database schema / pipeline / infrastructure → needs security review

## Open questions for the product owner

<!-- Real product questions only (direction, scope or release, legal, money, access). Do not guess. -->
