---
name: implement-requirement
description: Implement one Willowsum product requirement (e.g. BUD-03, ACC-10, AST-14a) from docs/requirements/ end to end — tests first, code, checks, one PR. Use when a task names a requirement ID to build or change.
---

# Implement a requirement

**Створено:** 2026-11-01 · **Оновлено:** 2026-12-19

Input: a requirement ID (or a small group from one module). Output: one pushed PR titled with the ID, local checks
green, every acceptance criterion covered by a test. No change to `apps/` or `packages/` for a release whose design the
owner has not approved: stop and tell the owner.

## 1. Load only what you need

1. `AGENTS.md`, if not in context.
2. `node tools/req-check/index.mjs --show <ID>@<release>` (e.g. `BUD-03@PoC`): the view, its dependencies, decisions
   and coverage. No such requirement → stop and tell the owner. Build only from the **view**, never the source
   `<ID>.md`; never edit a view (text changes: `change-requirement`).
3. Only the `00-general.md` sections it relies on; for UI, the `ds/` and `cmp/` files it names (grep).
4. The module card before its code; a missing module is created with the scaffold generator.

## 2. Plan (in the session, not a file)

Each AC and EC → its test (unit in the domain layer, integration on PostgreSQL in `apps/api`, e2e in `apps/web/e2e`);
schema changes in the module's own schema; API in the OpenAPI contract first; UI states; feature key and limits; roles
and scope; audit entries. A real product question → stop and ask (AGENTS.md «Ambiguity»); a small detail → decide and
record it (§5). Too big for one review round → split by criteria (backend / UI) now.

## 3. Branch and tests first

`git checkout -b <ID>-<short-slug>` from up-to-date `main` (or the branch the lead names). Write the tests and see them
fail for the right reason. Name each by item so `--coverage` maps it: `it('BUD-03@PoC AC2: …')`, `BUD-16@PoC v2 FR 3`,
`BUD-16@PoC EC2` (numbers as in that view); a table criterion without a number by its words (`criterion «…»`).
Include where relevant:
- permission tests (every role and a scoped member; PoC: the one user and other spaces);
- `402 PLAN_LIMIT_REACHED` with data still visible; `Decimal` money with mixed currencies; the audit entry;
- a fixed or injected clock (never re-read `Date.now()` to pick a window);
- a page test mocks all of its own requests, not only the ones it asserts on;
- every new write endpoint labelled `sensitive:money`: two simultaneous requests (`Promise.all`, same resource) give a
  consistent result, no double spend or lost update;
- a background job queue: a job in state `dead` and its daily recovery.

## 4. Implement and verify

- Hard rules: AGENTS.md. Money movements only through `ledger` (ARC-11).
- A new migration takes the number the brief gives; none given → the next free one in the module on `origin/main`,
  named in the report.
- UI: states, breakpoints and theme of the target release (PoC, PoC v2: 1280 px, light, П-25), uk and en strings,
  WCAG 2.2 AA, «Приховати суми» from MVP (not PoC); reuse design-system elements; the canvas is the visual reference. A
  PR that changes a screen or shared UI component carries the screenshot of
  [screen-from-canvas](../screen-from-canvas/SKILL.md) §6.
- Add the test files to «Перевіряється» in the **source** `<ID>.md` (one untagged line, or one per release range:
  `- [лише PoC] Перевіряється: …`), then `node tools/req-check/index.mjs --views`.
- Before tests: `pg_lsclusters`; if the cluster is down, `pg_ctlcluster 16 main start`.
- Checks, from the worktree (`cd <worktree> && pnpm typecheck`): typecheck, lint, unit tests of the changed packages,
  integration tests only of the changed or added test files (`pnpm db:test run -- pnpm --filter @willowsum/api exec vitest
  run --config vitest.integration.config.ts <files>`). The full integration suite and the full e2e suite run only in CI
  (owner, 2026-12-19): never run them locally, except one red CI job you are debugging. `node --test tools/req-check`, `--views` and `--check-mentions` (0 errors), `--coverage` (every AC and EC of your view
  covered). Without Docker: `WS_TEST_PG_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres pnpm db:test run -- <command>`.
  Traceability files and the report are not committed.
- **Screen change: affected e2e specs.** A PR that changes a screen or UI component, before push: grep `apps/web/e2e/`
  for what it changed (uk strings, aria names, routes, test ids) and run every matching spec
  (`pnpm --filter @willowsum/web e2e <spec files>`). Update them in the same PR with every assertion as strong: an
  assertion on a removed element becomes an equivalent check on its replacement. List the specs in the PR body, or why
  none apply.
- Fingerprints: once tests and code match the view, `node tools/req-check/index.mjs --update-fingerprints <ID>` and commit
  `<ID>.fingerprints.json`; `--check-fingerprints` shows 0 errors.
- A PR that changes `migrations/`, before push, «old code + new schema» (ARC-03 FR 4): with `main` in a scratch
  worktree `<base>` (`git worktree add <base> origin/main`):
  `cd <base> && pnpm install --frozen-lockfile && WS_COMPAT_SCHEMA_FROM=<worktree>/apps/api pnpm db:test run -- pnpm --filter @willowsum/api exec vitest run --config vitest.integration.config.ts src/modules --passWithNoTests`.
- Servers, databases, background processes: only your slot's ports and your own PIDs —
  [own ports](../../references/own-ports.md) (read when you start any of them).
- A test that fails only sometimes needs a root cause — [flaky tests](../../references/flaky-tests.md) (read when it
  happens). Never skip, weaken or quarantine a test.
- Quiet output: report failures only (`vitest run --reporter=dot`, `node --test --test-reporter=dot`, `pnpm -s`,
  `| tail -40`); read large files in parts after a narrow grep.

## 5. PR

Scratchpad files only under `pr<n>-impl/`; before setting a body from a file, check it names this PR. Before every push
and every body change:

```
git fetch origin main
node tools/pr-rules/index.mjs local --title "<the PR title>" --body-file <scratchpad>/pr<n>-impl/body.md
```

Exit 0 required; tick «Sensitive areas touched» if it lists `sensitive`; record the owner decision if it lists
`owner-decision` — [details](../../references/local-pr-checks.md) (read when the output is unclear). GitHub 502 / 503 /
«token store unavailable» → [retry rules](../../references/github-errors.md) (read when it happens).

Committing and pushing to your PR branch is part of the task; if the permission classifier refuses, stop and report it.
Open a draft PR with `.github/pull_request_template.md`: title `<ID>: <what>`; the criterion → test table (your
`--coverage` row); open owner questions; the sensitive box; «Follow-ups» (the lead opens the issues; agents never
create them); `docs/ops/integrations.md` updated for a new external service; the given attribution lines at the end.
Every body has (template «Size estimate (SP)») `SP: N (P10 a · P50 b · P90 c рядків)` (from the plan row, whole numbers;
without a row, your own estimate of the diff lines made before the work), `Рядок плану: wave-N.md №R` when from a plan
row (waves 1–3: `poc-wave-N.md`), and `Вид роботи: робота` (or `дефект`, `накладні`, `зміна обсягу`). Decisions go into
a **new** file `docs/decisions/log/YYYY-MM-DD-<slug>.md`: an owner decision as the lead reports it, a small detail as a «Рішення ведучого» line (format:
`pr-pipeline` §2).

**Self-check before review** (once): run the `review-pr` checklist (§2, §3) on `git diff origin/main...HEAD` as a hostile
reviewer (missing criteria, floats, hard-coded limits, scope leaks, personal data in logs) and the local secret-shaped
literal check. Fix what it finds; list it under «Self-check» in the body.

## Stop and hand over

- **After the local checks and the push you stop.** Do not wait for or poll CI; a red CI goes to a new
  `investigate-ci-failure` agent the lead starts.
- **At about 150 k tokens of context** (or the brief's figure): WIP commit and push, a 10-line state note (done, left,
  decisions, failing test, next command) in the PR body, or `pr<n>-impl/state.md` before the PR exists, and stop; give
  the note's place in your report.

**Report to the lead**, once, at most 5 lines, in this order — `PR: <url>`, `Head: <full SHA>`,
`Result: <CI, criteria covered or left>`, `Blockers: <… or —>`, `Owner questions: <… or —>`. Everything else goes
in the PR body.
