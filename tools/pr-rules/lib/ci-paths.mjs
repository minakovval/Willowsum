// Which heavy CI jobs a PR needs, by its changed paths (lead decision 2026-11-12: save GitHub Actions minutes).
// Used twice, so the two can never disagree:
// - the `changes` job of pr-checks.yml writes `<job>=true|false` outputs; a heavy job whose output is `false`
//   is skipped by its job-level `if` and its check run concludes `skipped`;
// - the daily check of main (daily.mjs) accepts a `skipped` required job only when this function, given the
//   merged PR's files, says the job was not needed. Anything else that is not `success` is still a violation.
// Fail closed: an unknown path, a truncated file list or an empty one runs every job.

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
  infra: /^(infra\/|tools\/infra-check\/|tools\/observability\/)/,
};

/**
 * `e2e` (NFR-07@PoC; owner 2026-12-07) does not run for app code: it runs on `main`, hourly and only when app code
 * changed (owner 2026-12-10; .github/workflows/e2e-main.yml, `e2eMainNeeded` below). A PR runs it only when it changes the specs or their harness (this regex), or
 * the pipeline and toolchain (EVERYTHING above, fail closed). Since the owner's decision of 2026-12-12 (option «б») a PR also
 * runs the specs that its changed interface files affect: that selection needs the checkout, so it is lib/e2e-select.mjs and
 * the `changes` job takes the union (`jobsToRun(...).e2e || selectE2e(...).run`). This function stays the lower bound the
 * daily check of main uses for «skipped is acceptable».
 */
// specs, helpers and playwright.config.ts; the API side of the harness the specs import (e2e-support.ts); the
// web package manifest, whose `e2e` script is what `pnpm test:e2e` runs (security review #1327).
export const E2E_HARNESS = /^(apps\/web\/e2e\/|apps\/api\/test\/e2e-support\.ts$|apps\/web\/package\.json$)/;

/**
 * «e2e on main» (owner 2026-12-10, option «г»; .github/workflows/e2e-main.yml) runs hourly, and only when app code
 * changed since its last successful run. Fail closed the other way round from the PR filter: it runs on every path
 * except the ones the specs provably do not read — documents (isDocsOnly), infrastructure, the repository tools
 * (tools/pr-rules is in EVERYTHING and still runs it) and the root lint, format and ignore files. Anything else
 * (apps/, packages/, manifests, the lockfile, build config, the specs and their harness, an unknown path) runs it.
 */
const E2E_NOT_READ = /^(infra\/|tools\/(?!synthetic\/|test-guards\/)|eslint\.config\.js$|\.prettierrc\.json$|\.prettierignore$|\.gitleaksignore$|\.gitignore$|\.dockerignore$)/;

/** @param {string[]} names paths changed since the last green run (renames: both names) */
export function e2eMainNeeded(names) {
  const code = names.filter((n) => !isDocsOnly(n));
  if (code.some((n) => EVERYTHING.test(n))) return true;
  return code.some((n) => !E2E_NOT_READ.test(n));
}

/**
 * @param {{ filename: string, previous_filename?: string }[]} files the PR's changed files (GitHub files API)
 * @param {{ truncated?: boolean }} [opts] truncated: the API returned fewer files than the PR has
 * @returns {Record<string, boolean>} job name → must run
 */
export function jobsToRun(files, { truncated = false } = {}) {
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
    e2e: code.some((n) => E2E_HARNESS.test(n)),
  };
}

/** The `$GITHUB_OUTPUT` lines of the `changes` job. */
export function outputLines(run) {
  return PATH_FILTERED_JOBS.map((j) => `${j}=${run[j] ? 'true' : 'false'}`).join('\n');
}
