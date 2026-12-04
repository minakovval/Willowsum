import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Version and commit of the web build (owner decision 2026-12-03, docs/decisions/log/2026-12-03-owner-versioning-and-waves.md),
 * shown in the app's footer. Decided when Vite builds or serves (vite.config.ts, vitest.config.ts `define`
 * `__WS_BUILD__`): `WS_VERSION` and `WS_COMMIT` from the build's environment (CI: tools/build-version), else the
 * root package.json's version and «dev». The app never reads git; the same patterns as the API's (apps/api/src/platform/config/build-info.ts).
 */
export interface WebBuildInfo {
  readonly version: string;
  readonly commit: string;
}

// `wave-3`, `wave-3-5-g0123456789ab`, `0.0.0-g0123456789ab`, `0.0.0`: tools/build-version; no poc-* tags.
const VERSION_PATTERN =
  /^(wave-[1-9][0-9]{0,3}(-[1-9][0-9]{0,5}-g[0-9a-f]{7,40})?|[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-g[0-9a-f]{7,40})?)$/;
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/;

function packageVersion(): string {
  const pkg = JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../package.json"), "utf8"),
  ) as { version?: unknown };
  if (typeof pkg.version !== "string") throw new Error("the root package.json has no version");
  return pkg.version;
}

/** The build info from an environment; a malformed value fails the build, naming the variable. */
export function webBuildInfo(env: Readonly<Record<string, string | undefined>>): WebBuildInfo {
  const version = env["WS_VERSION"] || packageVersion();
  const commit = env["WS_COMMIT"] || "dev";
  if (!VERSION_PATTERN.test(version))
    throw new Error("WS_VERSION is malformed (wave-N[-K-g<hex>] or a package version)");
  if (commit !== "dev" && !COMMIT_PATTERN.test(commit))
    throw new Error("WS_COMMIT is malformed (7–40 lower-case hex digits)");
  return { version, commit };
}
