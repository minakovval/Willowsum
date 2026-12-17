# Reviewer patches: forbidden files (`review-pr` §7, detail)

**Створено:** 2026-12-17 · **Оновлено:** 2026-12-17

Read when you apply a reviewer patch: check your own commit against these lists.

- **Sensitive path**: `SENSITIVE_PATHS` in `tools/pr-rules/lib/paths.mjs` (e.g. `tools/pr-rules`, migrations, auth),
  tests in those paths included.
- **Security test**: a test file (`.test.` or `.spec.`, its snapshot too) whose name starts with `isolation` or has a
  `security` or `sec<N>…` part, with `.it` or without, **or** is one of: `adr0013-append-only.it.test.ts`,
  `bypass.it.test.ts`, `no-network.test.ts`, `no-network-loaded.test.ts`, `guard.it.test.ts`,
  `guard-coverage.it.test.ts`, `guard-gates.it.test.ts`, `leak-check-guard.test.ts`, `leak-text.test.ts`,
  `redaction.test.ts`.
- **Rule file**: `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md` and `.claude/**`, in any folder and any letter case.
- E2e tests (`apps/web/e2e/**`) stay allowed.
- Helper (not in CI): `reviewerPatchViolations` in `tools/pr-rules/lib/reviewer-patches.mjs`.
- A patch never switches a test off, deletes a test file, removes or changes a test, suite or assertion, and never adds
  a directive comment (the list in [light confirmation](../../security-review/references/light-confirmation.md)); a changed test title is a text patch and
  stays allowed.
