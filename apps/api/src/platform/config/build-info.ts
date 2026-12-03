/**
 * Version and commit of this build (owner decision 2026-12-03, docs/decisions/log/2026-12-03-owner-versioning-and-waves.md),
 * shown by `/health/live` and the web app's footer. The build injects them as environment variables
 * (`WS_VERSION`, `WS_COMMIT`: computed in CI by tools/build-version, docker build args or the process environment,
 * checked by the config schema); without them the version is `PACKAGE_VERSION` (kept equal to the root package.json's
 * by a test) and the commit is «dev». Git is never read at runtime.
 */
export interface BuildInfo {
  readonly version: string;
  readonly commit: string;
}

/**
 * A version as the build computes it (tools/build-version, owner 2026-12-03): `git describe --tags --match 'wave-*'`
 * (`wave-3`, `wave-3-5-g0123456789ab`), before the first wave tag `0.0.0-g0123456789ab`, or the root package.json's
 * `0.0.0` when the build gives none. There are no poc-* tags.
 */
export const VERSION_PATTERN =
  /^(wave-[1-9][0-9]{0,3}(-[1-9][0-9]{0,5}-g[0-9a-f]{7,40})?|[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-g[0-9a-f]{7,40})?)$/;
/** A commit hash, short or full, lower-case hex. */
export const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/;
/** The commit of a build that was given none (local development, tests). */
export const DEV_COMMIT = "dev";
/** The version of a build given none: the root package.json's (a test keeps them equal; a module cannot import a file outside the app, ARC-01). */
export const PACKAGE_VERSION = "0.0.0";

/** The build info from the checked variables; an unset or empty one falls back. */
export function buildInfo(version: string | undefined, commit: string | undefined): BuildInfo {
  return { version: version || PACKAGE_VERSION, commit: commit || DEV_COMMIT };
}
