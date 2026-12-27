# CI gates: unit-test coverage and property tests

**Створено:** 2026-12-03 · **Оновлено:** 2026-12-27

Two gates of CICD-02@PoC that the PR pipeline did not enforce before (NFR-11@PoC FR 3 too). No new CI step: both run
inside jobs that already exist.

## Coverage (CICD-02 FR 5, NFR-11 FR 3)

- [`coverage.mjs`](coverage.mjs) gives the vitest `coverage` settings of `apps/api` and `packages/domain-kernel`
  (their `vitest.config.ts`). Coverage is on when `CI` is set (GitHub Actions; the jobs `web` and `api` run the unit tests) or
  with `WS_COVERAGE=1`; a local run of a few files is not judged.
- Line coverage of unit tests per layer, in [`coverage-baseline.json`](coverage-baseline.json):

  | Package | Layer | Files | Required | Baseline (main, 2026-12-03) |
  | --- | --- | --- | --- | --- |
  | `packages/domain-kernel` | domain | `src/**/*.ts` | 90 % | 95.69 % |
  | `apps/api` | domain | `src/modules/*/domain/**` | 90 % | 97.25 % |
  | `apps/api` | business logic | `src/modules/*/{domain,application}/**` | 80 % | 61.68 % (`shortfall`) |

- The threshold of a layer is max(required, baseline): vitest fails the run below the requirement and below the
  last value on main (coverage never decreases). A layer below its requirement on main carries
  `"shortfall": true`: it is held at its baseline, never lower, and every CI run prints a `::warning::` annotation
  with the gap. When it reaches the requirement the flag must go (the config refuses a met layer with the flag).
- Raise `baseline` in the same PR that raises the coverage (`WS_COVERAGE=1 pnpm --filter @willowsum/api test`
  prints the summary; take the lines percent of the layer, rounded down to 2 decimals). Never lower it.
- Test: `apps/api/test/cicd02-coverage-gate.test.ts` runs vitest on the synthetic package
  `apps/api/test/fixtures/coverage-gate` and shows the gate red (50 % of lines against 90 %, and against a baseline
  of 60 %) and green.

## Property tests (CICD-02 FR 6)

[`property-tests.mjs`](property-tests.mjs): money (`packages/domain-kernel/src`), the journal of entries
(`apps/api/src/modules/ledger`) and the owners' shares (`apps/api/src/modules/accounts`, or a file of `apps/api/test`
named `*owner-shares*`: that test needs several modules) each need a test file that a suite runs (`*.test.ts` or `*.it.test.ts`) with a `describe`/`it` title saying «property tests» and nothing skipped.
The suites keep them green. Test: `tools/pr-rules/test/cicd02-gates.test.mjs` (job `traceability`).

## Same schema (item 15)

[`same-schema.mjs`](same-schema.mjs) `<base-dir> <new-dir>` exits 0 only when everything that builds the database schema
is byte-identical in both; the job `api checks` then skips «old code + new schema» (ARC-03 FR 4). Test:
`tools/pr-rules/test/same-schema.test.mjs` (also holds the runner's imports inside the compared set).
