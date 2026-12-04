// Створено: 2026-12-03
// The build's version and commit (owner, 2026-12-03; README.md): pure functions, no git, no environment.

/** What `git describe --tags --match 'wave-*' --abbrev=12` prints: `wave-N` at the tag, `wave-N-K-g<hex>` after it. */
export const DESCRIBE_PATTERN = /^wave-[1-9][0-9]{0,3}(-[1-9][0-9]{0,5}-g[0-9a-f]{12,40})?$/;
/** The full commit hash `git rev-parse HEAD` prints. */
export const FULL_COMMIT_PATTERN = /^[0-9a-f]{40}$/;
/** The root package.json's version: `X.Y.Z`. */
export const PACKAGE_VERSION_PATTERN = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/;
/** Hex digits of the commit in the version without a wave tag (the same as describe's `--abbrev`). */
export const ABBREV = 12;

/**
 * The build's `{ version, commit }`. `describe` is git describe's output, or null when no `wave-*` tag is reachable
 * yet; then the version is `<package.json version>-g<12 hex>` (`0.0.0-g0123456789ab`). Every value is checked: a
 * malformed tag or commit throws (fails the build) instead of reaching the apps or `$GITHUB_ENV`.
 */
export function buildVersion({ describe, commit, packageVersion }) {
  if (typeof commit !== 'string' || !FULL_COMMIT_PATTERN.test(commit))
    throw new Error('the commit is not a full lower-case hex hash');
  if (describe === null) {
    if (typeof packageVersion !== 'string' || !PACKAGE_VERSION_PATTERN.test(packageVersion))
      throw new Error('the root package.json has no X.Y.Z version');
    return { version: `${packageVersion}-g${commit.slice(0, ABBREV)}`, commit };
  }
  if (typeof describe !== 'string' || !DESCRIBE_PATTERN.test(describe))
    throw new Error(`the nearest wave tag is malformed (expected wave-N): ${JSON.stringify(String(describe).slice(0, 80))}`);
  return { version: describe, commit };
}

/** The lines for `$GITHUB_ENV` (values already checked by buildVersion: no newline can reach the file). */
export function githubEnvLines({ version, commit }) {
  return `WS_VERSION=${version}\nWS_COMMIT=${commit}\n`;
}
