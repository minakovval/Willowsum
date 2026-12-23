<!-- Створено: 2026-11-01 · Оновлено: 2026-12-07 -->

## Requirement

<!-- The PR title must start with the requirement ID, e.g. `BUD-03: safe-to-spend widget`.
     Link the release view you built from, e.g. docs/requirements/bud/BUD-03.poc.md (generated; for a
     requirement not migrated yet, its one file). Requirement text is changed only in the source
     (docs/requirements/bud/BUD-03.md), never in a view; regenerate the views with
     `node tools/req-check/index.mjs --views`.
     One requirement (or one small group) per PR. Until the owner has approved the design of the target
     release and started its development (PoC: 2026-11-06), PRs for that release change only requirements,
     design and docs — not apps/ or packages/ (`.claude/references/design-before-code.md` (AGENTS.md links it)). -->

## Owner decision

<!-- For changes to requirements, AGENTS.md or skills: a line `Рішення власника (YYYY-MM-DD): …` (CI checks it) with the decision this PR implements (date, quote,
     link) — also recorded in docs/decisions/. Small details decided by the lead: list them here. -->

## Impact (requirement changes)

<!-- Output of `node tools/req-check/index.mjs --impact <ID>`: dependent slices updated here, or follow-up
     issues. Scope moved with `--move`: its warnings (changed item numbers and their citations, mentions of the
     moved items) and what was done with each. Ran `node tools/req-check/index.mjs --views`,
     `node tools/req-check/index.mjs --check-mentions` and `node --test tools/req-check` (0 errors). The
     traceability files and the req-check report are not committed: CI generates them. Before pushing or setting
     this body: `node tools/pr-rules/index.mjs local --title "<title>" --body-file <this body>`. -->

## Acceptance criteria covered

<!-- Each criterion / edge case number from the release view → the test that covers it (tests named by item,
     e.g. `BUD-03@PoC AC2`, so `node tools/req-check/index.mjs --coverage` maps them).
     If the requirement is split across PRs, say which criteria are left. -->

## Size estimate (SP)

<!-- Every PR, every kind of work (owner decision 2026-12-11: «будь яка робота має бути оцінена»): one line, before
     the work, `SP: <N> (P10 <a> · P50 <b> · P90 <c> рядків)` — whole numbers, SP ∈ {1, 2, 3, 5, 8, 13, 21, 34},
     0 < a ≤ b ≤ c; SP is (b / 100)^0,72 rounded to the nearest of them (docs/process/sp.md).
     From a plan row: the row's blind estimate, and `Рядок плану: wave-N.md №R`. Without a plan row (process,
     defect, scope change, tools): the author's own estimate of the diff lines, made before the work and not revised.
     A missing, malformed or doubled line fails the description check. The line is read by `tools/pr-rules` and
     `tools/token-report` (CI computes the SP price from it, no tokens). Not a code span, not inside a comment. -->

<!-- Every PR (owner decision 2026-12-07): one line `Вид роботи: <value>`, the value one of
     `робота` (a requirement, screen or feature), `дефект` (fixes a bug or a broken check, stabilises tests),
     `накладні` (process, pipeline, tools, plans, reports), `зміна обсягу` (moves or rewrites requirements).
     Missing, doubled or another value fails the description check (`tools/pr-rules/lib/work-kind.mjs`); the
     dashboard and `tools/token-report` split the spending by it. Not a code span, not inside a comment. -->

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

- [ ] One automated test per acceptance criterion and edge case
- [ ] Permission tests for every role and a scoped member (if data access changed)
- [ ] Entitlement check with the requirement's feature key (if it has plan limits)
- [ ] Empty / loading / error states; widths 390, 768, 1280 px (PoC and PoC v2: 1280 only, light theme); uk and en strings
- [ ] Screen or shared UI component changed: 1280 px Playwright screenshot with long names/texts — path: `<path>` and a short description below; not a screen PR: «n/a» (owner, 2026-11-19; `.claude/skills/screen-from-canvas/SKILL.md` §6)

## Sensitive areas touched

- [ ] Auth / permissions / encryption / money / import / database schema / pipeline / infrastructure → needs security review

## Open questions for the product owner

<!-- Real product questions only (direction, scope or release, legal, money, access). Do not guess. -->
