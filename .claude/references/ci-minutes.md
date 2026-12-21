# CI minutes and path filters

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-21

Read when you add or change a workflow, or a job was skipped by its path filter.

**CI minutes**: jobs stay lean and path-filtered; do not add scheduled or frequent workflows without counting their
minutes. A new push cancels the PR's run in progress; the pnpm store is cached. The job `changes` skips `web`, `api`,
`local-env`, `infra` and `e2e` when the PR's paths do not need them (docs-only PRs skip all five); `e2e` (NFR-07@PoC,
Chromium only) runs in a PR only when it changes `apps/web/e2e/` or the pipeline and toolchain. A skipped job counts as
passed only when `tools/pr-rules/lib/ci-paths.mjs` says the PR did not need it. On each push to `main`:
«Requirements traceability» publishes the generated traceability files; «Contract check on main» runs
`pnpm contract:check` and `pnpm typecheck`.

**e2e on main, hourly**: «e2e on main» (`.github/workflows/e2e-main.yml`) runs on a schedule (minute :23) and by
hand, not on push. Its job `decide` (read-only token) finds the head SHA of the last run whose `e2e` job ran (success or
failure) and runs the specs only when app code changed since then (`e2eMainNeeded` in `tools/pr-rules/lib/ci-paths.mjs`);
no earlier run or a manual start always runs. A failure turns the run red and comments on (or opens) the open issue
labelled `main-check`, naming the range tested (last green SHA..tested SHA). The PR check `e2e` stays in
`pr-checks.yml`; `tools/pr-rules` (`REQUIRED_WORKFLOWS`) requires it. The steps of the two `e2e` jobs are kept equal by
`tools/pr-rules/test/e2e-main.test.mjs`. No selection by section: pages assemble several modules.

**Evaluator scenarios** (`.github/workflows/evaluator.yml`): `pnpm evaluator` nightly on `main` (03:17 UTC; a failure
turns the run red) and on a PR that changes `docs/requirements/**` (informational, `continue-on-error`). Who reacts to
a red run: [evaluator nightly](evaluator-nightly.md).

**The limit that bites is jobs, not minutes**: the repository is public, so minutes are free, but GitHub runs at most 20
jobs of the account at once; the rest wait (2026-12-19..21: never more than 20 at a time, in a busy hour a job waited
110 s at the median and 379 s at p90; a full PR started 12–14 jobs). Before you add a job, see whether an existing one has a free core. Two
integration shards share a runner, each with a PostgreSQL server of its own (`tools/ci-gates/integration-shards.mjs`).
`e2e` has none to share: its specs in two parallel lanes took as long as in one, and the load spec ran out of time
(2026-12-21, #2175). Three integration shards on a runner slowed each test 1.6–1.8 times, and one ran over its
limit of 30 s.

**Heavy tests once** (owner, 2026-12-21): the integration shards and `e2e` run once per PR, before the merge. On a draft
PR they are put off and the job `heavy-tests-deferred` runs instead: its success means «the heavy tests of this head have
not run», not a pass. The gate `api` is then green without them. «Ready for review» starts a full run; every later push
to a PR that is not a draft runs everything again. So keep the PR a draft until its reviews are Ready; mark it ready
earlier only when the change itself needs a heavy test on CI. `merge-ready.mjs`, `automerge.mjs`, `tools/lead` and the
daily check never count a deferred head as green. The test PR of `batch.mjs` is a draft that runs them.

**The job `api` in parts**: `api checks` (module boundaries, contract, flags, schema, migrations, old code + new schema,
the image) and `api integration 1/3` … `3/3`: 6 shards (`vitest --shard=i/6`), two at a time on each runner. The
required check stays `api`: a small job that fails unless all parts passed. The parts are not required by name
(`tools/pr-rules/lib/workflows.mjs` leaves out a matrix job another job needs). In the log each line starts with its
shard, `[2/6]`. Reproduce one shard locally:
`pnpm db:test run -- pnpm --filter @willowsum/api exec vitest run --config vitest.integration.config.ts --shard=1/6`
(a test that passes alone but fails in its shard depends on another file: fix the dependency,
[flaky tests](flaky-tests.md)).
