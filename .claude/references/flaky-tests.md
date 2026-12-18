# A test that fails only sometimes

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-18

Read when a test fails intermittently, locally or in CI.

A test that fails only sometimes needs a root cause, never «load», «flake» or «timeout under load»: reproduce it,
compare with `main`, find the cause. If you cannot find it in this PR, list it under «Follow-ups» with the evidence
(run link, log lines, how to reproduce); the lead opens the issue. Never skip, quarantine or raise a timeout without a
stated basis, and never weaken a test to make it pass.

**Register.** Every CI job that passes after one rerun gets a comment in issue #610 (run link, job, test, first error
line), posted by the `investigate-ci-failure` agent that re-ran it. A second failure of the same test: the lead starts a
fix agent at once.

## Реєстр

Classes already fixed; do not reintroduce them:

- A short number in a leak check (`not.toContain("500")`) collides with a uuid, a hex `supportId` or timestamp
  milliseconds: use `leakText(...)` and `leakNumber(...)` (`apps/api/test/leak-text.ts`) or the exact full value.
- Tests sharing a folder (`apps/api/test/.tmp`) delete each other's files; whole-tree analysis tests need a timeout of
  their own.
- A process-wide `--max-old-space-size` in NODE_OPTIONS overrides a worker's `resourceLimits`: the parent ends a worker
  whose heap passes its limit (`runIsolated`).
- A page rendered many times in one `it`: one page per test (`it.each`). Still left: `grid06.test.tsx`,
  `acc04-session.test.tsx`, `signUp.test.tsx`, `acc08b-space.test.tsx`.
- A heading shown while data still loads, then a synchronous `getByRole`: wait for the loaded state (`resultShown()`:
  heading, then no `aria-busy`).
