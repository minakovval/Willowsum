import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildServer } from "../process/server.ts";
import { buildInfo, DEV_COMMIT, PACKAGE_VERSION } from "./build-info.ts";
import { ConfigError, loadConfig } from "./config.ts";

/**
 * Owner decision 2026-12-03 (docs/decisions/log/2026-12-03-owner-versioning-and-waves.md): the version and the commit
 * of the build in the `/health` API. Injected by the build (`WS_VERSION`, `WS_COMMIT`), else package.json and «dev».
 */
const env = {
  WS_DB_HOST: "localhost",
  WS_DB_NAME: "willowsum",
  WS_DB_PROBE_PASSWORD: "probe-secret-value-0001",
  WS_DB_CONTEXT_PASSWORD: "context-secret-value-01",
  WS_DB_PASSWORD_LEDGER: "s3cr3t-value-for-ledger-0001",
};
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const load = (extra: Record<string, string>) => loadConfig({ ...env, ...extra }, "api", ["ledger"]);

describe("owner decision 2026-12-03: version and commit in /health", () => {
  it("/health/live returns the build's version and commit next to its status", async () => {
    const app = buildServer({
      readiness: async () => ({ ready: true }),
      build: { version: "wave-3-5-g0123456789ab", commit: COMMIT },
    });
    const live = await app.inject("/health/live");
    expect(live.statusCode).toBe(200);
    expect(live.json()).toEqual({ status: "live", version: "wave-3-5-g0123456789ab", commit: COMMIT });
    await app.close();
  });

  it("without injected values: the root package.json's version and «dev»", async () => {
    const rootPackage = JSON.parse(
      readFileSync(new URL("../../../../../package.json", import.meta.url), "utf8"),
    ) as {
      version: string;
    };
    expect(PACKAGE_VERSION).toBe(rootPackage.version);
    expect(PACKAGE_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(buildInfo(undefined, undefined)).toEqual({ version: PACKAGE_VERSION, commit: DEV_COMMIT });
    const app = buildServer({ readiness: async () => ({ ready: true }) });
    expect((await app.inject("/health/live")).json()).toEqual({
      status: "live",
      version: PACKAGE_VERSION,
      commit: "dev",
    });
    await app.close();
  });

  it("/health/ready keeps its contract: a closed set without the build fields", async () => {
    const build = { version: "wave-3-5-g0123456789ab", commit: COMMIT };
    let state: { ready: true } | { ready: false; reason: string } = { ready: true };
    const app = buildServer({ readiness: async () => state, build });
    expect((await app.inject("/health/ready")).json()).toEqual({ status: "ready" });
    state = { ready: false, reason: "schema-behind" };
    const notReady = await app.inject("/health/ready");
    expect(notReady.statusCode).toBe(503);
    expect(notReady.json()).toEqual({ status: "not-ready", reason: "schema-behind" });
    await app.close();
  });

  it("the configuration takes WS_VERSION and WS_COMMIT; unset or empty falls back", () => {
    for (const version of ["wave-3", "wave-12-5-g0123456789ab", "0.0.0-g0123456789ab", "0.0.0"])
      expect(load({ WS_VERSION: version }).build.version).toBe(version);
    expect(load({ WS_VERSION: "wave-3-5-g0123456789ab", WS_COMMIT: COMMIT }).build).toEqual({
      version: "wave-3-5-g0123456789ab",
      commit: COMMIT,
    });
    expect(load({ WS_COMMIT: "0123abc" }).build).toEqual({ version: PACKAGE_VERSION, commit: "0123abc" });
    expect(load({}).build).toEqual({ version: PACKAGE_VERSION, commit: "dev" });
    // A docker build without the build args leaves both variables empty (apps/api/Dockerfile).
    expect(load({ WS_VERSION: "", WS_COMMIT: "" }).build).toEqual({
      version: PACKAGE_VERSION,
      commit: "dev",
    });
  });

  it("a malformed value stops the start, naming the variable and never echoing its value (ARC-02 FR 3)", () => {
    for (const [name, value] of [
      ["WS_VERSION", "1.0 <script>"],
      ["WS_VERSION", "x".repeat(65)],
      // There are no poc-* tags (owner, 2026-12-03): only `wave-N[-K-g<hex>]` and a package version.
      ["WS_VERSION", "poc-0.2"],
      ["WS_VERSION", "wave-x"],
      ["WS_VERSION", "latest"],
      ["WS_COMMIT", "dev"],
      ["WS_COMMIT", "ABCDEF0"],
      ["WS_COMMIT", "0123abc; rm"],
    ] as const) {
      let error: unknown;
      try {
        load({ [name]: value });
      } catch (e) {
        error = e;
      }
      expect(error, `${name}=${value}`).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).variables).toEqual([name]);
      expect((error as Error).message).not.toContain(value);
    }
  });

  it("the build info never reads git at runtime: no child process, no .git", () => {
    const source = readFileSync(new URL("./build-info.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/child_process|execSync|spawn|\.git\b|rev-parse/);
  });

  it("the API image takes both values as build args", () => {
    const dockerfile = readFileSync(new URL("../../../Dockerfile", import.meta.url), "utf8");
    expect(dockerfile).toMatch(/^ARG WS_VERSION=""$/m);
    expect(dockerfile).toMatch(/^ARG WS_COMMIT=""$/m);
    expect(dockerfile).toMatch(/^ENV WS_VERSION=\$\{WS_VERSION\} WS_COMMIT=\$\{WS_COMMIT\}$/m);
  });
});
