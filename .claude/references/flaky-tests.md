# A test that fails only sometimes

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-05

Shared by several skills. Read when a test fails intermittently, locally or in CI.

A test that fails only sometimes needs a root cause, never «load», «flake» or «timeout under load» as the
explanation: reproduce it, compare with `main`, find the cause (#146: tests sharing
`apps/api/test/.tmp` deleted each other's folders; whole-tree analysis tests ran without a timeout of their
own). If you cannot find it in this PR, list it under «Follow-ups» with the evidence (run link, log lines,
how to reproduce); the lead opens the issue. Never skip, quarantine or raise a timeout without a stated basis.

**Register.** Every CI job that passes after one rerun gets a comment in issue #610 (run link, job, test, first
error line), posted by the `investigate-ci-failure` agent that re-ran it. A second failure of the same test: the lead
starts a fix agent at once. A test is never weakened to make it pass (`security-review` §0 bans).

## Реєстр

One line per green-on-rerun flake: test, date, PR, cause. The full list is the comments in issue #610 (posted by the `investigate-ci-failure` agent);
the lines below are the classes already fixed. A second occurrence of the same test → a fix agent in the same segment.

- Short number in a leak check (`not.toContain("500")` on a body, a payload or a log): collides with a uuid, a hex
  `supportId` or timestamp milliseconds. 2026-12-01, #881 and 2026-12-03, process review 55 proposal 2: use
  `leakText(...)` and `leakNumber(...)` (apps/api/test/leak-text.ts), or the exact full value.
- `imp06-parse-worker.test.ts › PARSE_MEMORY`, 60 s timeout, 2026-12-03 (main 27980744, a996e26d): a process-wide
  `--max-old-space-size` in NODE_OPTIONS overrides the worker's `resourceLimits`, so the hog grew to 8 GB. The parent
  now ends a worker whose heap passes its limit (`runIsolated`).
- A page rendered many times in one `it` (`shell.test.tsx` seven whole-app renders): one page per test (`it.each`).
  Left, 4–5 renders in a loop: `grid06.test.tsx` (two loops over five screens), `acc04-session.test.tsx`,
  `signUp.test.tsx`, `acc08b-space.test.tsx`.
- `imp08c-result.test.tsx › openDialog` and 20 more tests, 2026-12-05 (PR #1218, run 47519319148): the heading
  «Імпорт завершено» is on screen while the batch or the result still loads, and the test then read the button
  synchronously (`getByRole` after only the heading wait). All tests wait through `resultShown()` (heading, then no
  `aria-busy`). Check: a 150 ms delay in the fake result route failed 24 of 49 before, 0 after.
