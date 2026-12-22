import { describe, expect, it } from "vitest";
import {
  connectionsOfStack,
  MIGRATION_AND_OPERATOR_CONNECTIONS,
  POSTGRES_MAX_CONNECTIONS,
} from "../db/connection-budget.ts";
import { ConfigError, loadConfig, modulePasswordVariable } from "./config.ts";
import { JOB_CONNECTIONS } from "../db/connection-budget.ts";

const secretA = "s3cr3t-value-for-ledger-0001";
const base = {
  WS_DB_HOST: "localhost",
  WS_DB_NAME: "willowsum",
  WS_DB_PROBE_PASSWORD: "probe-secret-value-0001",
  WS_DB_CONTEXT_PASSWORD: "context-secret-value-01",
  WS_DB_PASSWORD_LEDGER: secretA,
  WS_DB_PASSWORD_BANK_MONOBANK: "another-secret-value-02",
};

/** What the api role needs with live providers (ACC-01 FR 12: CAPTCHA and mail), synthetic values. */
const liveIdentity = {
  WS_WEB_ORIGIN: "https://app.example.org",
  WS_CAPTCHA_SECRET: "synthetic-synthetic-synthetic",
  WS_MAIL_API_KEY: "synthetic-synthetic-synthetic",
  WS_MAIL_FROM: "Willowsum <no-reply@example.org>",
  // ACC-01 FR 16: the family's addresses (synthetic).
  WS_SIGNUP_ALLOWLIST: "olena.synthetic@example.test",
};
/** A deployed api role runs the live providers only (ACC-01 FR 12). */
const deployedApi = { WS_PROVIDER_MODE: "live", ...liveIdentity };

function errorOf(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error("expected a ConfigError");
}

describe("ARC-02 FR 3 / CICD-12 FR 3: configuration checked by a schema at start", () => {
  it("reads a complete configuration with defaults", () => {
    const config = loadConfig(base, "api", ["ledger", "bank-monobank"]);
    expect(config).toMatchObject({ role: "api", port: 8080, shutdownTimeoutMs: 30_000 });
    expect(config.database).toMatchObject({ host: "localhost", port: 5432, name: "willowsum", ssl: true });
    expect(config.database.modulePasswords.get("bank-monobank")).toBe("another-secret-value-02");
    expect(modulePasswordVariable("bank-monobank")).toBe("WS_DB_PASSWORD_BANK_MONOBANK");
  });

  it("ARC-07 / П-24: the plan matrix source defaults to every feature enabled; another value is refused by name", () => {
    expect(loadConfig(base, "api", ["ledger", "bank-monobank"]).planEntitlements).toBe("all-enabled");
    const error = errorOf(() =>
      loadConfig({ ...base, WS_PLAN_ENTITLEMENTS: "premium" }, "api", ["ledger", "bank-monobank"]),
    );
    expect(error.variables).toEqual(["WS_PLAN_ENTITLEMENTS"]);
  });

  it("ARC-05 FR 2: provider ports run their test implementation unless WS_PROVIDER_MODE=live; another value is refused by name", () => {
    expect(loadConfig(base, "api", ["ledger"]).providerMode).toBe("test");
    expect(
      loadConfig({ ...base, WS_PROVIDER_MODE: "live", ...liveIdentity }, "api", ["ledger"]).providerMode,
    ).toBe("live");
    const error = errorOf(() => loadConfig({ ...base, WS_PROVIDER_MODE: "sandbox-xyz" }, "api", ["ledger"]));
    expect(error.variables).toEqual(["WS_PROVIDER_MODE"]);
    expect(error.message).not.toContain("sandbox-xyz");
  });

  it("ARC-09 FR 1: telemetry is kept in memory unless WS_TELEMETRY says otherwise; otlp needs the endpoint and its secret header", () => {
    expect(loadConfig(base, "api", ["ledger"]).telemetry).toEqual({ mode: "test", environment: "local" });
    expect(loadConfig({ ...base, WS_TELEMETRY: "off" }, "worker", ["ledger"]).telemetry.mode).toBe("off");
    const authorization = "Basic c3ludGhldGljOnRva2VuLXZhbHVl";
    const otlp = loadConfig(
      {
        ...base,
        WS_TELEMETRY: "otlp",
        WS_TELEMETRY_ENVIRONMENT: "production",
        WS_OTLP_ENDPOINT: "https://otlp-gateway.example.eu/otlp",
        WS_OTLP_AUTHORIZATION: authorization,
        WS_PROVIDER_MODE: "live", // a deployed scheduler runs the live providers only (VAL-05 FR 3, FR 4)
      },
      "scheduler",
      ["ledger"],
    ).telemetry;
    expect(otlp).toEqual({
      mode: "otlp",
      environment: "production",
      otlp: { endpoint: "https://otlp-gateway.example.eu/otlp", authorization },
    });
    const missing = errorOf(() => loadConfig({ ...base, WS_TELEMETRY: "otlp" }, "api", ["ledger"]));
    expect(missing.variables).toEqual(["WS_OTLP_AUTHORIZATION", "WS_OTLP_ENDPOINT"]);
    // Plain http only for a collector on this machine; a URL with credentials or a query is refused — by name.
    for (const endpoint of [
      "http://collector.example.eu/otlp",
      "https://user:pass@collector.example.eu",
      "https://collector.example.eu/otlp?token=abc",
      "not a url",
    ]) {
      const error = errorOf(() =>
        loadConfig(
          { ...base, WS_TELEMETRY: "otlp", WS_OTLP_ENDPOINT: endpoint, WS_OTLP_AUTHORIZATION: authorization },
          "api",
          ["ledger"],
        ),
      );
      expect(error.variables).toEqual(["WS_OTLP_ENDPOINT"]);
      expect(error.message).not.toContain(endpoint);
    }
    const weak = errorOf(() =>
      loadConfig(
        {
          ...base,
          WS_TELEMETRY: "otlp",
          WS_OTLP_ENDPOINT: "http://localhost:4318",
          WS_OTLP_AUTHORIZATION: "short",
        },
        "api",
        ["ledger"],
      ),
    );
    expect(weak.variables).toEqual(["WS_OTLP_AUTHORIZATION"]);
    expect(weak.message).not.toContain("short");
    expect(
      errorOf(() => loadConfig({ ...base, WS_TELEMETRY: "grafana" }, "api", ["ledger"])).variables,
    ).toEqual(["WS_TELEMETRY"]);
  });

  it("review of PR #85: staging and production must choose telemetry explicitly and never keep it in memory", () => {
    const otlpVars = {
      WS_OTLP_ENDPOINT: "https://otlp-gateway.example.eu/otlp",
      WS_OTLP_AUTHORIZATION: "Basic c3ludGhldGljOnRva2VuLXZhbHVl",
    };
    for (const environment of ["staging", "production"]) {
      for (const mode of [undefined, "test"]) {
        const env = {
          ...base,
          ...deployedApi,
          WS_TELEMETRY_ENVIRONMENT: environment,
          ...(mode ? { WS_TELEMETRY: mode } : {}),
        };
        expect(errorOf(() => loadConfig(env, "api", ["ledger"])).variables).toEqual(["WS_TELEMETRY"]);
      }
      const env = { ...base, WS_TELEMETRY_ENVIRONMENT: environment, WS_TELEMETRY: "otlp", ...otlpVars };
      expect(loadConfig(env, "worker", ["ledger"]).telemetry.mode).toBe("otlp");
      const off = { ...base, ...deployedApi, WS_TELEMETRY_ENVIRONMENT: environment, WS_TELEMETRY: "off" };
      expect(loadConfig(off, "api", ["ledger"]).telemetry.mode).toBe("off");
    }
    // Elsewhere the default stays `test`.
    for (const environment of ["local", "ci", "preview-85"])
      expect(
        loadConfig({ ...base, WS_TELEMETRY_ENVIRONMENT: environment }, "api", ["ledger"]).telemetry.mode,
      ).toBe("test");
  });

  it("PoC (owner, 2026-11-12): production runs without export — WS_TELEMETRY=off needs no OTLP variables; test stays refused", () => {
    const production = { ...base, ...deployedApi, WS_TELEMETRY_ENVIRONMENT: "production" };
    const off = loadConfig({ ...production, WS_TELEMETRY: "off" }, "api", ["ledger"]);
    expect(off.telemetry).toEqual({ mode: "off", environment: "production" });
    expect(off.deployed).toBe(true);
    expect(
      errorOf(() => loadConfig({ ...production, WS_TELEMETRY: "test" }, "api", ["ledger"])).variables,
    ).toEqual(["WS_TELEMETRY"]);
  });

  it("review of PR #85: an endpoint with a bare «?» or «#» is refused (the signal paths would land after it)", () => {
    for (const endpoint of [
      "https://otlp-gateway.example.eu/otlp?",
      "https://otlp-gateway.example.eu/otlp#",
    ]) {
      const env = {
        ...base,
        WS_TELEMETRY: "otlp",
        WS_OTLP_ENDPOINT: endpoint,
        WS_OTLP_AUTHORIZATION: "Basic c3ludGhldGljOnRva2VuLXZhbHVl",
      };
      expect(errorOf(() => loadConfig(env, "api", ["ledger"])).variables).toEqual(["WS_OTLP_ENDPOINT"]);
    }
  });

  it("criterion «старт із пропущеним обов'язковим секретом»: refuses to start, names the variable, not the value", () => {
    const env: Record<string, string> = { ...base };
    delete env["WS_DB_PASSWORD_LEDGER"];
    const error = errorOf(() => loadConfig(env, "worker", ["ledger", "bank-monobank"]));
    expect(error.variables).toEqual(["WS_DB_PASSWORD_LEDGER"]);
    expect(error.message).toBe("Configuration error: missing or invalid WS_DB_PASSWORD_LEDGER");
  });

  it("an invalid value is reported by name only: the value never appears in the error", () => {
    const weak = "short1";
    const error = errorOf(() =>
      loadConfig({ ...base, WS_DB_PASSWORD_LEDGER: weak, WS_PORT: "99999", WS_DB_SSL: "maybe" }, "api", [
        "ledger",
        "bank-monobank",
      ]),
    );
    expect(error.variables).toEqual(["WS_DB_PASSWORD_LEDGER", "WS_DB_SSL", "WS_PORT"]);
    const text = `${error.message} ${error.stack ?? ""} ${JSON.stringify(error)}`;
    for (const value of [weak, "99999", "maybe", secretA, "probe-secret-value-0001"])
      expect(text).not.toContain(value);
  });

  it("CICD-04: listens on every interface by default and only on 127.0.0.1 when WS_HOST says so", () => {
    const modules = ["ledger", "bank-monobank"];
    expect(loadConfig(base, "api", modules).host).toBe("0.0.0.0");
    expect(loadConfig({ ...base, WS_HOST: "127.0.0.1" }, "worker", modules).host).toBe("127.0.0.1");
    expect(errorOf(() => loadConfig({ ...base, WS_HOST: "example.org" }, "api", modules)).variables).toEqual([
      "WS_HOST",
    ]);
  });

  it("refuses an unknown role", () => {
    expect(errorOf(() => loadConfig(base, "cron", ["ledger", "bank-monobank"])).variables).toEqual([
      "--role (api | worker | scheduler)",
    ]);
  });

  it("ARC-01 FR 3: the connection budget and the wait for a connection are configurable, bounded and have defaults", () => {
    const db = loadConfig(base, "api", ["ledger", "bank-monobank"]).database;
    expect(db.connectionBudget).toBe(20);
    expect(db.connectionTimeoutMillis).toBe(10_000);
    const set = loadConfig(
      { ...base, WS_DB_CONNECTION_BUDGET: "20", WS_DB_CONNECTION_TIMEOUT_MS: "3000" },
      "api",
      ["ledger", "bank-monobank"],
    ).database;
    expect([set.connectionBudget, set.connectionTimeoutMillis]).toEqual([20, 3000]);
    expect(
      errorOf(() => loadConfig({ ...base, WS_DB_CONNECTION_BUDGET: "95" }, "api", ["ledger"])).variables,
    ).toEqual(["WS_DB_CONNECTION_BUDGET"]);
  });

  it("FIN-12@poc FR 8 (#494): a space's share of each module pool is configurable and bounded; unset — the pool's default", () => {
    expect(loadConfig(base, "api", ["ledger"]).database.spaceShare).toBeUndefined();
    expect(loadConfig({ ...base, WS_DB_SPACE_SHARE: "1" }, "api", ["ledger"]).database.spaceShare).toBe(1);
    for (const v of ["0", "-1", "1.5", "91", "x"])
      expect(
        errorOf(() => loadConfig({ ...base, WS_DB_SPACE_SHARE: v }, "api", ["ledger"])).variables,
        v,
      ).toEqual(["WS_DB_SPACE_SHARE"]);
  });

  it("IMP-19 follow-up (#1627): WS_UPLOAD_MEMORY_MIB is an integer 100-8192 MiB; unset — absent (the default of file-storage, 512)", () => {
    expect(loadConfig(base, "api", ["ledger"]).files.uploadMemoryMib).toBeUndefined();
    for (const v of ["100", "512", "8192"])
      expect(loadConfig({ ...base, WS_UPLOAD_MEMORY_MIB: v }, "api", ["ledger"]).files.uploadMemoryMib).toBe(
        Number(v),
      );
    for (const v of ["99", "8193", "0", "-1", "1.5", "x", ""])
      expect(
        errorOf(() => loadConfig({ ...base, WS_UPLOAD_MEMORY_MIB: v }, "api", ["ledger"])).variables,
        v,
      ).toEqual(["WS_UPLOAD_MEMORY_MIB"]);
  });

  it("ARC-04 (#1191, #1281): WS_WORKER_CONCURRENCY is an integer 1-15; unset — absent (the queue's default 4); the budget must hold JOB_CONNECTIONS per job and the dispatch connection", () => {
    expect(JOB_CONNECTIONS).toBe(3);
    expect(loadConfig(base, "worker", ["ledger"]).workerConcurrency).toBeUndefined();
    // The default budget (16) holds the default concurrency 4 (4 × 3 + 1 = 13) and 5 (16), not 8.
    for (const c of ["1", "4", "5"])
      expect(loadConfig({ ...base, WS_WORKER_CONCURRENCY: c }, "worker", ["ledger"]).workerConcurrency).toBe(
        Number(c),
      );
    expect(
      loadConfig({ ...base, WS_WORKER_CONCURRENCY: "8", WS_DB_CONNECTION_BUDGET: "25" }, "worker", ["ledger"])
        .workerConcurrency,
    ).toBe(8);
    expect(
      loadConfig({ ...base, WS_WORKER_CONCURRENCY: "15", WS_DB_CONNECTION_BUDGET: "46" }, "worker", [
        "ledger",
      ]).workerConcurrency,
    ).toBe(15);
    for (const v of ["0", "-1", "1.5", "16", "x", ""])
      expect(
        errorOf(() => loadConfig({ ...base, WS_WORKER_CONCURRENCY: v }, "worker", ["ledger"])).variables,
        v,
      ).toEqual(["WS_WORKER_CONCURRENCY"]);
    // #1281: 8 jobs each holding up to 3 connections (own module, a nested module, a nested transaction of it) wait
    // for each other's slots when the budget is smaller than 8 × 3 + 1: refused at start-up, naming the variable.
    for (const budget of [undefined, "16", "24"])
      expect(
        errorOf(() =>
          loadConfig(
            {
              ...base,
              WS_WORKER_CONCURRENCY: "8",
              ...(budget === undefined ? {} : { WS_DB_CONNECTION_BUDGET: budget }),
            },
            "worker",
            ["ledger"],
          ),
        ).variables,
        String(budget),
      ).toEqual(["WS_WORKER_CONCURRENCY"]);
  });

  it("ARC-04 (#1281): the worker's budget check also holds for the queue's default concurrency, and only the worker is checked", () => {
    // Unset WS_WORKER_CONCURRENCY runs DEFAULT_CONCURRENCY (4) jobs: 4 × 3 + 1 = 13 slots, refused below, naming the budget.
    expect(
      loadConfig({ ...base, WS_DB_CONNECTION_BUDGET: "13" }, "worker", ["ledger"]).workerConcurrency,
    ).toBeUndefined();
    expect(
      errorOf(() => loadConfig({ ...base, WS_DB_CONNECTION_BUDGET: "12" }, "worker", ["ledger"])).variables,
    ).toEqual(["WS_DB_CONNECTION_BUDGET"]);
    // A shared environment with WS_WORKER_CONCURRENCY must not stop the api or the scheduler (they run no jobs).
    for (const role of ["api", "scheduler"] as const)
      expect(
        loadConfig({ ...base, WS_WORKER_CONCURRENCY: "8" }, role, ["ledger"]).workerConcurrency,
        role,
      ).toBe(8);
  });

  it("ARC-01 FR 3: the default connection budget is per process role and the stack's sum stays well under 100", () => {
    const budgetOf = (role: string): number =>
      loadConfig(base, role, ["ledger", "bank-monobank"]).database.connectionBudget;
    expect([budgetOf("api"), budgetOf("worker"), budgetOf("scheduler")]).toEqual([20, 16, 4]);
    // One api + worker + scheduler, each with its outside connections, plus migrations and psql.
    expect(connectionsOfStack(1) + MIGRATION_AND_OPERATOR_CONNECTIONS).toBeLessThanOrEqual(
      POSTGRES_MAX_CONNECTIONS - 30,
    );
    // A scaled deploy with two api processes still leaves room.
    expect(connectionsOfStack(2) + MIGRATION_AND_OPERATOR_CONNECTIONS).toBeLessThan(
      POSTGRES_MAX_CONNECTIONS - 10,
    );
    // An explicit value wins over the role default.
    expect(
      loadConfig({ ...base, WS_DB_CONNECTION_BUDGET: "13" }, "worker", ["ledger", "bank-monobank"]).database
        .connectionBudget,
    ).toBe(13);
  });

  it("ARC-03: the household-binding role ws_context needs its own password", () => {
    expect(loadConfig(base, "api", ["ledger", "bank-monobank"]).database.contextPassword).toBe(
      "context-secret-value-01",
    );
    const env: Record<string, string> = { ...base };
    delete env["WS_DB_CONTEXT_PASSWORD"];
    expect(errorOf(() => loadConfig(env, "api", ["ledger", "bank-monobank"])).variables).toEqual([
      "WS_DB_CONTEXT_PASSWORD",
    ]);
  });

  it("CICD-04: locally the files may live in a directory the role processes share; never deployed, never beside S3", () => {
    const mods = ["ledger", "bank-monobank"];
    expect(loadConfig({ ...base, WS_FILES_DIR: "/tmp/ws-files" }, "worker", mods).files.dir).toBe(
      "/tmp/ws-files",
    );
    expect(loadConfig(base, "worker", mods).files.dir).toBeUndefined();
    expect(
      errorOf(() => loadConfig({ ...base, WS_FILES_DIR: "relative" }, "worker", mods)).variables,
    ).toEqual(["WS_FILES_DIR"]);
    const s3 = {
      WS_S3_ENDPOINT: "http://127.0.0.1:8333",
      WS_S3_REGION: "eu-local-1",
      WS_S3_BUCKET: "willowsum-files",
      WS_S3_ACCESS_KEY_ID: "WSLOCALSYNTHETIC",
      WS_S3_SECRET_ACCESS_KEY: "synthetic-synthetic-synthetic",
    };
    expect(
      errorOf(() => loadConfig({ ...base, ...s3, WS_FILES_DIR: "/tmp/ws-files" }, "worker", mods)).variables,
    ).toEqual(["WS_FILES_DIR"]);
    for (const environment of ["staging", "production"])
      expect(
        errorOf(() =>
          loadConfig(
            {
              ...base,
              WS_TELEMETRY: "off",
              WS_TELEMETRY_ENVIRONMENT: environment,
              WS_PROVIDER_MODE: "live",
              WS_FILES_DIR: "/tmp/ws-files",
            },
            "worker",
            mods,
          ),
        ).variables,
      ).toContain("WS_FILES_DIR");
  });

  it("IMP-19@import FR 6: the virus checker is named by WS_CLAMD_ADDRESS; the test one never deployed, never beside clamd", () => {
    const mods = ["ledger", "bank-monobank"];
    for (const address of ["/run/clamav/clamd.ctl", "clamav:3310"])
      expect(loadConfig({ ...base, WS_CLAMD_ADDRESS: address }, "api", mods).files.clamdAddress).toBe(
        address,
      );
    expect(loadConfig(base, "api", mods).files).not.toHaveProperty("testScanner", true);
    expect(loadConfig({ ...base, WS_FILE_SCANNER: "test" }, "api", mods).files.testScanner).toBe(true);
    const bad = (env: Record<string, string>) =>
      errorOf(() => loadConfig({ ...base, ...env }, "api", mods)).variables;
    expect(bad({ WS_CLAMD_ADDRESS: "clamav" })).toEqual(["WS_CLAMD_ADDRESS"]);
    expect(bad({ WS_FILE_SCANNER: "off" })).toEqual(["WS_FILE_SCANNER"]);
    expect(bad({ WS_FILE_SCANNER: "test", WS_CLAMD_ADDRESS: "clamav:3310" })).toEqual(["WS_FILE_SCANNER"]);
    // Also without a deployed environment name: live providers mean real users' files.
    expect(
      errorOf(() => loadConfig({ ...base, WS_FILE_SCANNER: "test", WS_PROVIDER_MODE: "live" }, "api", mods))
        .variables,
    ).toContain("WS_FILE_SCANNER");
    for (const environment of ["staging", "production"])
      expect(
        bad({
          WS_TELEMETRY: "off",
          WS_TELEMETRY_ENVIRONMENT: environment,
          WS_PROVIDER_MODE: "live",
          WS_FILE_SCANNER: "test",
        }),
      ).toContain("WS_FILE_SCANNER");
  });

  it("NFR-12 / ACC-07: the erasure log folder and the erasure login are read; the login belongs to the worker alone", () => {
    const mods = ["ledger", "bank-monobank"];
    const url = "postgres://migrator@127.0.0.1:5432/willowsum";
    const config = loadConfig(
      { ...base, WS_ERASURE_LOG_DIR: "/tmp/ws-erasure-log", WS_ERASURE_ADMIN_URL: url },
      "worker",
      mods,
    );
    expect(config.erasure).toEqual({ logDir: "/tmp/ws-erasure-log", adminUrl: url });
    expect(loadConfig(base, "worker", mods).erasure).toEqual({});
    expect(errorOf(() => loadConfig({ ...base, WS_ERASURE_ADMIN_URL: url }, "api", mods)).variables).toEqual([
      "WS_ERASURE_ADMIN_URL",
    ]);
    expect(
      errorOf(() => loadConfig({ ...base, WS_ERASURE_LOG_DIR: "relative" }, "worker", mods)).variables,
    ).toEqual(["WS_ERASURE_LOG_DIR"]);
    expect(
      errorOf(() => loadConfig({ ...base, WS_ERASURE_ADMIN_URL: "not a url" }, "worker", mods)).variables,
    ).toEqual(["WS_ERASURE_ADMIN_URL"]);
  });
});
