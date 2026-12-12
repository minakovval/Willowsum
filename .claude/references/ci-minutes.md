# CI minutes and path filters

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-10

Moved out of AGENTS.md without change. Read when you add or change a workflow, or a job was skipped by its path filter.

**CI minutes** (the repository is
public since 2026-11-13, so GitHub Actions minutes are free, but jobs stay lean and path-filtered): a new push cancels the PR's run in progress;
the pnpm store is cached; the job `changes` skips `web`, `api`, `local-env`, `infra` and `e2e`
when the PR's paths do not need them (docs-only PRs skip all five; `e2e`, NFR-07@PoC, runs in a PR only when it changes `apps/web/e2e/` (specs and harness)
or the pipeline and toolchain (owner 2026-12-07, was: every code change), with only Chromium installed and cached (WebKit dropped from CI, owner 2026-11-20); a skipped job concludes `skipped` and
counts as passed only when `tools/pr-rules/lib/ci-paths.mjs` says the PR did not need it). Do not add
scheduled or frequent workflows without counting their minutes. «Requirements traceability» runs once per push to
`main` (about a minute) to publish the generated traceability files; «Contract check on main» runs `pnpm contract:check` and `pnpm typecheck` once per push to `main` (about a minute and a half, owner 2026-11-20).

**e2e on main, hourly** (owner 2026-12-10, option «г»; was after every merge, 2026-12-07): «e2e on main» (`.github/workflows/e2e-main.yml`) runs on a
schedule (hourly, minute :23) and by hand, not on push. Its first job `decide` (read-only token) finds the head SHA of the last run
whose `e2e` job ran (success or failure; a skipped or cancelled one tested nothing) and runs the 75 specs (about 8 minutes) only when app code changed since then (`e2eMainNeeded` in
`tools/pr-rules/lib/ci-paths.mjs`); no earlier e2e run or a manual start always runs. A failure turns the run
red and comments on (or opens) the open issue labelled `main-check`, the one the daily check uses, naming the commit range tested
(last green SHA..tested SHA); while `main` stays red and unchanged the e2e does not repeat: it runs again only after the next app-code change. The required check
`e2e` of a PR stays in `pr-checks.yml` and is `skipped` when the PR did not need it; no branch protection or ruleset
names it (free plan), `tools/pr-rules` (`REQUIRED_WORKFLOWS`) does. The steps of the two `e2e` jobs are kept equal by
`tools/pr-rules/test/e2e-main.test.mjs`. No selection by section: pages assemble several modules.

**Evaluator scenarios** (`.github/workflows/evaluator.yml`, owner 2026-12-12): `pnpm evaluator` once a night on `main` (03:17 UTC, outside 06–09 Pacific time; a failure turns the run red) and on a PR that changes `docs/requirements/**` (informational, not required, `continue-on-error`); about 10 minutes a night. Who reacts to a red run: [evaluator nightly](evaluator-nightly.md).

**The job `api` in parts** (integration tests in 5 shards, owner 2026-11-27, was 3): the matrix job `api-parts` runs six parallel parts, each with its own
PostgreSQL 17 service — `api checks` (module boundaries, contract, flags, schema, migrations, old code + new
schema, the image) and `api integration 1/5` … `5/5` (`vitest --shard=i/5`, split by file). The
required check stays `api`: a small job that needs the parts and fails unless all six passed; it and the parts are
skipped together by the path filter. The parts are not required by name (`tools/pr-rules/lib/workflows.mjs`
leaves out a matrix job another job needs). Cost: six runners each install the workspace (about 1–2 min each), so
the minutes go up a little while the wall time drops. Reproduce one shard locally:
`pnpm db:test run -- pnpm --filter @willowsum/api exec vitest run --config vitest.integration.config.ts --shard=1/5`
(a test that passes alone but fails in its shard on a fresh cluster depends on another file: fix the dependency,
[flaky tests](flaky-tests.md)).
