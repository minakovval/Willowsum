# test-balance (CICD-02)

Splits the slow test files into parts of about equal time.

- `apps/web/e2e/spec-seconds.json`: the e2e parts of pull requests (`WS_E2E_PART`, `playwright.config.ts`). The serial
  acceptance and load projects run in the last part. `e2e-main` still runs every spec on one stack.
- `apps/api/test/file-seconds.json`: the integration shards (`apps/api/test/balanced-sequencer.ts`).

A file without a recorded time gets the median, so a new test needs no update here. Refresh from the logs of one CI run
when the parts drift apart:

    node tools/test-balance/times.mjs e2e-part1.log e2e-part2.log > apps/web/e2e/spec-seconds.json
    node tools/test-balance/times.mjs int1.log int2.log int3.log int4.log int5.log > apps/api/test/file-seconds.json

Tried and rejected: turning `fsync`, `synchronous_commit` and `full_page_writes` off gives nothing (319 s vs 335 s).
