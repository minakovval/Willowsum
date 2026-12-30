# CI minutes and path filters

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-30

Read when you add or change a workflow, or a job was skipped by its path filter.

**CI minutes**: jobs stay lean and path-filtered; do not add scheduled or frequent workflows without counting their
minutes. A new push cancels the PR's run in progress (draft and ready runs separately); the pnpm store is cached. The job `changes` skips `web`, `api`,
`local-env`, `infra` and `e2e` when the PR's paths do not need them (docs-only PRs skip all five). `e2e` (NFR-07@PoC,
Chromium only) in a PR: all specs for server or money-kernel code of the full categories (auth, permissions,
encryption, money, import, schema), the pipeline, toolchain and e2e harness; the affected specs for changed spec files
and the sign-in, import and money-entry screens (`e2eWebScreen`); the accessibility spec `ds06-a11y-v2.spec.ts` for
any product code of `apps/web/src` or `packages/ui/src` (owner, 2026-12-30); none for `i18n` or `api-contract` alone. A skipped job counts as
passed only when `tools/pr-rules/lib/ci-paths.mjs` says the PR did not need it. On each push to `main`:
«Requirements traceability» publishes the generated traceability files; «Contract check on main» runs
`pnpm contract:check` and `pnpm typecheck`.

**e2e on main, every 3 hours**: «e2e on main» (`.github/workflows/e2e-main.yml`) runs on a schedule (minute :23) and by
hand, not on push. Its job `decide` (read-only token) finds the head SHA of the last run whose `e2e` job ran (success or
failure) and runs the specs only when app code changed since then (`e2eMainNeeded` in `tools/pr-rules/lib/ci-paths.mjs`);
no earlier run or a manual start always runs. A failure or a timeout comments on (or opens) its own open issue
labelled `main-check`, naming the range tested (last green SHA..tested SHA). The PR check `e2e` stays in
`pr-checks.yml`; `tools/pr-rules` (`REQUIRED_WORKFLOWS`) requires it. The steps of the two `e2e` jobs are kept equal by
`tools/pr-rules/test/e2e-main.test.mjs`. No selection by section: pages assemble several modules.

**Idle engine files** (owner, 2026-12-25): a PR that changes only recognition engine `.ts` files (with docs and the
module card) that no code outside the engine reaches skips `e2e` and the integration shards
(`tools/pr-rules/lib/engine-idle.mjs`, read from the checkout; in doubt everything runs). Connecting a file brings the
full run back. The backstop for the shards is «Integration tests on main» (`integration-main.yml`, nightly and by hand),
which alerts like «e2e on main», on its own issue; its check names start with «main».

**Evaluator scenarios** (`.github/workflows/evaluator.yml`): `pnpm evaluator` nightly on `main` (03:17 UTC; a failure
turns the run red) and on a PR that changes `docs/requirements/**` (informational, `continue-on-error`). Who reacts to
a red run: [evaluator nightly](evaluator-nightly.md).

**The limit that bites is jobs, not minutes**: the repository is public, so minutes are free, but GitHub runs at most 20
jobs of the account at once; the rest wait (2026-12-19..21: never more than 20 at a time, in a busy hour a job waited
110 s at the median and 379 s at p90). Sharing a runner did not help (#2175, 2026-12-21):
three integration shards on one runner slowed each test 1.6–1.8 times, and with two shards BUD-14 AC19 (up to 25 s of its
30 s limit with the runner to itself) still ran out of time; `e2e` in two parallel lanes took as long as in one.

**Heavy tests once** (owner, 2026-12-21): the integration shards and `e2e` run once per PR, before the merge. On a draft
PR they are put off and the job `heavy-tests-deferred` runs instead: its success means «the heavy tests of this head have
not run», not a pass. The gate `api` is then green without them. «Ready for review» starts a full run at once, next to
the draft's run of the same commit if that is still going (owner, 2026-12-25); merge tools then go by the newer workflow
run. Every later push to a PR that is not a draft runs everything again. So keep the PR a draft until its reviews are Ready; mark it ready
earlier only when the change itself needs a heavy test on CI. `merge-ready.mjs`, `automerge.mjs`, `tools/lead` and the
daily check never count a deferred head as green. The test PR of `batch.mjs` is a draft that runs them.

**The jobs `api` and `e2e` in parts**, each on its own runner: `api checks` (module boundaries, contract, flags, schema,
migrations, the image; old code + new schema only when `tools/ci-gates/same-schema.mjs` finds a difference),
`api integration 1/7` … `7/7` and, when all specs run, two `e2e` parts, split by recorded time
([test-balance](../../tools/test-balance/README.md)). The required checks stay `api` and `e2e`: small jobs that fail
unless every part passed; the parts are not required by name. Reproduce one shard:
`pnpm db:test run -- pnpm --filter @willowsum/api exec vitest run --config vitest.integration.config.ts --shard=1/7`
(a test that fails only in its shard depends on another file: fix it, [flaky tests](flaky-tests.md)).
