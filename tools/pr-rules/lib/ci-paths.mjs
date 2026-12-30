// Which heavy CI jobs a PR needs, by its changed paths (lead decision 2026-11-12: save GitHub Actions minutes).
// Used twice, so the two can never disagree:
// - the `changes` job of pr-checks.yml writes `<job>=true|false` outputs; a heavy job whose output is `false`
//   is skipped by its job-level `if` and its check run concludes `skipped`;
// - the daily check of main (daily.mjs) accepts a `skipped` required job only when this function, given the
//   merged PR's files, says the job was not needed. Anything else that is not `success` is still a violation.
// Fail closed: an unknown path, a truncated file list or an empty one runs every job.
// `engineIdle` (owner 2026-12-25) is the answer of lib/engine-idle.mjs, read from a checkout: the PR changes only
// recognition engine files the product does not use yet, so `e2e` and the integration shards are not needed.
import { categoriesOf } from './paths.mjs';

/** Jobs that may be skipped by paths. `requirements`, `secrets`, `security`, `traceability` and `changes` always run. */
export const PATH_FILTERED_JOBS = ['web', 'api', 'local-env', 'infra', 'e2e'];

/**
 * Paths that no heavy job reads: documentation, design snapshots, agent rules and skills. Exception: the
 * module catalogue in docs/requirements/arc/ARC-01*.md is read by the api job (check:modules).
 */
export function isDocsOnly(filename) {
  if (/^docs\/requirements\/arc\/ARC-01/.test(filename)) return false;
  if (/^(docs|design|\.claude)\//.test(filename)) return true;
  if (/^[^/]+\.md$/.test(filename)) return true; // AGENTS.md, CLAUDE.md, README.md at the root
  return filename === '.github/pull_request_template.md';
}

/** Changes that run every heavy job: the pipeline itself, this filter, the toolchain and the root manifest. */
export const EVERYTHING = /^(\.github\/|tools\/pr-rules\/|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|\.nvmrc$|\.npmrc$)/;

/**
 * Path prefixes of the narrow jobs; `web` and `api` check the whole workspace and run on any non-docs change. `e2e`
 * (NFR-07@PoC, owner 2026-12-07) is filtered by `E2E_HARNESS` below instead.
 */
const NARROW = {
  'local-env': /^(infra\/local\/|tools\/local-env\/)/,
  // brand/ (DS-02): the server files take the app address and name from it, and the infra tests read it.
  infra: /^(infra\/|brand\/|tools\/infra-check\/|tools\/observability\/)/,
};

/**
 * `e2e` (NFR-07@PoC; owner 2026-12-07) runs on `main`, every 3 hours and only when app code changed (owner 2026-12-10 and
 * 2026-12-23; .github/workflows/e2e-main.yml, `e2eMainNeeded` below). A PR runs it when it changes the specs or their
 * harness (this regex), the pipeline and toolchain (EVERYTHING above, fail closed), or what `e2eAllFor` / `e2eWebScreen`
 * below name. Which specs run needs the checkout (lib/e2e-select.mjs); the `changes` job takes the union
 * (`jobsToRun(...).e2e || selectE2e(...).run`). This function is what the daily check of main uses for «skipped is
 * acceptable».
 */
// specs, helpers and playwright.config.ts; the API side of the harness the specs import (e2e-support.ts); the
// web package manifest, whose `e2e` script is what `pnpm test:e2e` runs (security review #1327); tools/test-balance
// decides which specs each e2e part runs (CICD-02).
export const E2E_HARNESS = /^(apps\/web\/e2e\/|apps\/api\/test\/e2e-support\.ts$|apps\/web\/package\.json$|tools\/test-balance\/)/;

/**
 * Light process until the first server launch (owner, 2026-12-23): a PR also runs the e2e for server or money code of a
 * full-process category (every spec) and for the sign-in, money entry and import screens (the affected specs,
 * lib/e2e-select.mjs). Every other screen and packages/ui, i18n, api-contract wait for `main`, except the one
 * accessibility spec below.
 */
const E2E_SERVER_CATEGORIES = ['auth', 'permissions', 'encryption', 'money', 'import', 'schema'];
const E2E_WEB = /^apps\/web\/src\/((auth|import|importHistory|importRules|importTemplates|transactions|accounts|settings)\/|pages\/ImportWizardPage\.tsx$)/;
const NOT_CODE = /(^|\/)test\/|\.test\.(ts|tsx|mjs)$|\.md$/i;
/** Server or domain code whose change runs every spec. */
export const e2eAllFor = (name) => /^(apps\/api|packages\/domain-kernel)\//.test(name) && !NOT_CODE.test(name) && categoriesOf(name).some((c) => E2E_SERVER_CATEGORIES.includes(c));
/** A screen file whose change runs the specs it affects. */
export const e2eWebScreen = (name) => E2E_WEB.test(name) && !NOT_CODE.test(name);
/**
 * NFR-08@ds, DS-14@ds FR 7 (owner 2026-12-30: the measurable rules of the UX guide are checked automatically and a
 * violation blocks the merge): any product code of the web app or the UI library also runs the accessibility spec, the
 * one that opens every route. It is added to the selection and never widens it.
 */
export const E2E_A11Y_SPEC = 'ds06-a11y-v2.spec.ts';
/** PRs merged before the rule had no such run: the daily check does not ask them for it. */
export const E2E_A11Y_FROM = '2026-12-31T00:00:00Z';
export const e2eA11y = (name) => /^(apps\/web|packages\/ui)\/src\//.test(name) && !NOT_CODE.test(name);

/**
 * «e2e on main» (owner 2026-12-10, option «г»; .github/workflows/e2e-main.yml) runs every 3 hours, and only when app code
 * changed since its last successful run. Fail closed the other way round from the PR filter: it runs on every path
 * except the ones the specs provably do not read — documents (isDocsOnly), infrastructure, the repository tools
 * (tools/pr-rules is in EVERYTHING and still runs it) and the root lint, format and ignore files. Anything else
 * (apps/, packages/, manifests, the lockfile, build config, the specs and their harness, an unknown path) runs it.
 */
const E2E_NOT_READ = /^(infra\/|tools\/(?!synthetic\/|test-guards\/|test-balance\/)|eslint\.config\.js$|\.prettierrc\.json$|\.prettierignore$|\.gitleaksignore$|\.gitignore$|\.dockerignore$)/;

/** @param {string[]} names paths changed since the last green run (renames: both names) */
export function e2eMainNeeded(names) {
  const code = names.filter((n) => !isDocsOnly(n));
  if (code.some((n) => EVERYTHING.test(n))) return true;
  return code.some((n) => !E2E_NOT_READ.test(n));
}

/**
 * @param {{ filename: string, previous_filename?: string }[]} files the PR's changed files (GitHub files API)
 * @param {{ truncated?: boolean, engineIdle?: boolean, a11y?: boolean }} [opts] truncated: the API returned fewer files
 *   than the PR has; a11y: false only for the daily check of a PR merged before E2E_A11Y_FROM
 * @returns {Record<string, boolean>} job name → must run
 */
export function jobsToRun(files, { truncated = false, engineIdle = false, a11y = true } = {}) {
  const all = Object.fromEntries(PATH_FILTERED_JOBS.map((j) => [j, true]));
  if (truncated || !files?.length) return all;
  const names = files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  const code = names.filter((n) => !isDocsOnly(n));
  if (code.some((n) => EVERYTHING.test(n))) return all;
  return {
    web: code.length > 0,
    api: code.length > 0,
    'local-env': code.some((n) => NARROW['local-env'].test(n)),
    infra: code.some((n) => NARROW.infra.test(n)),
    e2e: engineIdle !== true && code.some((n) => E2E_HARNESS.test(n) || e2eAllFor(n) || e2eWebScreen(n) || (a11y && e2eA11y(n))),
  };
}

/**
 * The integration shards of `api` (job `api-integration` of pr-checks.yml). Owner decision 2026-12-17 (option 2:
 * PRs without server changes skip the server tests) as the lead narrowed it the same day: only the shards are skipped;
 * the part `api checks` keeps the rule of `api` above, because its tests scan web, tools and infra files (NFR-15, DAT-05,
 * ARC-07). A shard is skipped only when every changed code path is one the shards provably do not read:
 * - apps/web/src, e2e and public: the shards start the web dev server only in local-dev.it.test.ts, and the dev server
 *   reads vite.config.ts and what it imports (the apps/web root files and src/auth/captcha/config.ts, kept);
 * - packages/ui and packages/i18n: not dependencies of apps/api (only unit tests of `api checks` read them);
 * - the repository tools that apps/api and its workspace dependencies (packages/api-contract, packages/domain-kernel,
 *   tools/synthetic) never import; tools/test-guards, tools/local-env, tools/ci-gates and tools/test-balance (the
 *   vitest configs) are imported, so they are not listed.
 * A package.json anywhere (the install of every shard) and every other path (apps/api, the dependencies above, root
 * config, infra, evaluator, the ARC-01 catalogue, an unknown or new folder) run them. Fail closed as everywhere.
 */
const API_INTEGRATION_NOT_READ =
  /^(?!.*(^|\/)package\.json$)(apps\/web\/(src\/(?!auth\/captcha\/config\.ts$)|e2e\/|public\/)|packages\/(ui|i18n)\/|tools\/(build-version|codemods|design|evaluator|followups|housekeeping|infra-check|lead-hooks|observability|owner-answers|pipeline-status|plan-status|pr-cycle|progress-dashboard|req-check|screenshots|security-scan|token-report|ui-guards|wave-notes|worktree-clean)\/)/;

/**
 * Whether the PR needs the integration shards of `api` (output `api_integration` of the `changes` job). Never true
 * when `api` itself is not needed; a truncated or empty list, and EVERYTHING, run them.
 * @param {{ filename: string, previous_filename?: string }[]} files
 * @param {{ truncated?: boolean, engineIdle?: boolean }} [opts]
 */
export function apiIntegrationNeeded(files, { truncated = false, engineIdle = false } = {}) {
  if (truncated || !files?.length) return true;
  if (!jobsToRun(files).api || engineIdle === true) return false;
  const code = files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)).filter((n) => !isDocsOnly(n));
  // EVERYTHING (pipeline, filter, toolchain) is never in the skipped set, so it runs them too.
  return code.some((n) => !API_INTEGRATION_NOT_READ.test(n));
}

/**
 * Heavy tests once per PR, before the merge (owner 2026-12-21, docs/decisions/log/2026-12-21-owner-heavy-tests-once.md):
 * on a draft PR the integration shards of `api` and `e2e` are put off until the PR is marked ready for review. The job
 * with this name in pr-checks.yml runs only then, so its check run says «the heavy tests of this head have not run».
 * Every tool that decides on a merge reads it: merge-ready.mjs `ciVerdict`, tools/lead/ml.sh, daily.mjs `checkCi`.
 */
export const HEAVY_DEFERRED_JOB = 'heavy-tests-deferred';

/**
 * Whether the head's heavy tests are put off: the event and the PR as it is now are both a draft (a re-run of a draft's
 * run after the PR became ready runs everything), the PR needs heavy tests, and it is not a group test PR of
 * tools/lead/batch.mjs (a draft that is never marked ready and exists to run them). Anything unknown: not put off.
 * @param {{ event: any, live: any, needed: boolean }} o `event`, `live`: the pull request of the event and of the API
 */
export function heavyDeferred({ event, live, needed }) {
  if (needed !== true || event?.draft !== true || live?.draft !== true) return false;
  const head = live.head;
  const sameRepo = head?.repo?.id != null && head.repo.id === live.base?.repo?.id;
  if (typeof head?.ref !== 'string' || (sameRepo && head.ref.startsWith('mq/batch-'))) return false;
  return true;
}

/**
 * «Is check run `o` of an older run of pr-checks.yml than `r`?» for the runs of one head (owner 2026-12-25: the full
 * run after «Ready for review» starts next to the draft's run of the same commit). Check suite ids grow with the runs;
 * start times and check run ids do not: the older run's jobs may start and finish after the newer one's. So an older
 * run's result never stands in for a newer run's. A run of pr-checks.yml is known by its `changes` or marker job;
 * anything else (another workflow, no suite id) is not ordered here.
 */
export function olderPrRun(runs) {
  const suites = new Set(runs.filter((r) => r.name === 'changes' || r.name === HEAVY_DEFERRED_JOB).map((r) => r.check_suite?.id).filter(Number.isSafeInteger));
  return (o, r) => suites.has(o.check_suite?.id) && suites.has(r.check_suite?.id) && o.check_suite.id < r.check_suite.id;
}

const HEAVY_RUN = /^(e2e( part \d+\/\d+)?|api integration \d+\/\d+)$/;
const HEAVY_SKIP = /^(e2e( (part \d+\/\d+|\$\{\{ matrix\.part \}\}))?|api (integration \d+\/\d+|\$\{\{ matrix\.part \}\}))$/;

/**
 * The check runs by check suite (one suite = one workflow run; a re-run, full or partial, stays in it), the latest of
 * each name. Ids order the attempts of one suite and the suites themselves, never two jobs of one attempt: a partial
 * re-run copies the jobs it does not repeat, with new ids in any order (#2184). A run without a suite id is left out.
 */
function bySuite(runs) {
  const suites = new Map();
  for (const r of runs) {
    const key = r.check_suite?.id;
    if (!Number.isSafeInteger(key)) continue;
    if (!suites.has(key)) suites.set(key, new Map());
    const names = suites.get(key);
    if (!names.has(r.name) || (r.id ?? 0) > (names.get(r.name).id ?? 0)) names.set(r.name, r);
  }
  return suites;
}

const isPut = (r) => r?.name === HEAVY_DEFERRED_JOB && r.conclusion !== 'skipped';
const putOff = (names) => isPut(names.get(HEAVY_DEFERRED_JOB));

/** One workflow run that ran the heavy tests: its marker is skipped, its own gate `api` and at least one heavy job succeeded, and no heavy job ended otherwise. */
function ranHeavy(names) {
  const heavy = [...names.values()].filter((r) => HEAVY_RUN.test(r.name ?? '') && r.conclusion !== 'skipped');
  return names.get(HEAVY_DEFERRED_JOB)?.conclusion === 'skipped' && names.get('api')?.conclusion === 'success' && heavy.length > 0 && heavy.every((r) => r.conclusion === 'success');
}

/**
 * The heavy tests of a head, from its check runs:
 * - `never-deferred`: no run put them off;
 * - `ran`: a workflow run newer than every run that put them off, or a later attempt of the last one, ran them
 *   (`ranHeavy`). A skipped marker alone proves nothing: check runs belong to the commit, so a second PR on it with a
 *   docs-only diff skips the marker and the tests;
 * - `deferred`: the newest run with a marker put them off (a draft);
 * - `unfinished`: the full run after the draft has not (or not successfully) finished.
 * Fail closed: a marker that put them off without a suite id defers the head; other runs without one prove nothing.
 */
export function heavyState(runs) {
  if (runs.some((r) => isPut(r) && !Number.isSafeInteger(r.check_suite?.id))) return 'deferred';
  const suites = [...bySuite(runs)].filter(([, names]) => names.has(HEAVY_DEFERRED_JOB));
  // any attempt that put them off counts (the daily check lists all attempts), not only the latest marker of its suite
  const put = runs.filter(isPut).map((r) => r.check_suite.id);
  if (!put.length) return 'never-deferred';
  const last = Math.max(...put);
  const after = suites.filter(([id, names]) => id > last || (id === last && !putOff(names)));
  if (after.some(([, names]) => ranHeavy(names))) return 'ran';
  return after.length ? 'unfinished' : 'deferred';
}

/** Whether heavy tests were put off on this head and no full run after that has run them. */
export const heavyStillDeferred = (runs) => ['deferred', 'unfinished'].includes(heavyState(runs));

/**
 * `runs` without the heavy jobs that a draft's run skipped, once a newer run has run them: a partial re-run of the
 * draft's run gives those skips new, higher ids. Before that nothing is left out.
 */
export function withoutDraftSkips(runs, state = heavyState(runs)) {
  if (state !== 'ran') return runs;
  const drafts = new Set([...bySuite(runs)].filter(([, names]) => putOff(names)).map(([id]) => id));
  return runs.filter((r) => !(r.conclusion === 'skipped' && HEAVY_SKIP.test(r.name ?? '') && drafts.has(r.check_suite?.id)));
}

/** The `$GITHUB_OUTPUT` lines of the `changes` job. */
export function outputLines(run) {
  return PATH_FILTERED_JOBS.map((j) => `${j}=${run[j] ? 'true' : 'false'}`).join('\n');
}
