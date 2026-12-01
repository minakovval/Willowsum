import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.ts";

const base = {
  WS_DB_HOST: "localhost",
  WS_DB_NAME: "willowsum",
  WS_DB_PROBE_PASSWORD: "probe-secret-value-0001",
  WS_DB_CONTEXT_PASSWORD: "context-secret-value-01",
  WS_DB_PASSWORD_LEDGER: "s3cr3t-value-for-ledger-0001",
};
const load = (extra: Record<string, string>) => () => loadConfig({ ...base, ...extra }, "api", ["ledger"]);

describe("PR 873 security: connection budget and timeout are bounded", () => {
  it("rejects a zero, negative, fractional, text or huge budget", () => {
    for (const v of ["0", "1", "-5", "2.5", "abc", "91", "1000000"])
      expect(load({ WS_DB_CONNECTION_BUDGET: v }), v).toThrow(ConfigError);
    expect(load({ WS_DB_CONNECTION_BUDGET: "2" })().database.connectionBudget).toBe(2);
    expect(load({ WS_DB_CONNECTION_BUDGET: "90" })().database.connectionBudget).toBe(90);
  });
  it("rejects a timeout of 0 (wait forever), negative, below 1 s or above 120 s", () => {
    for (const v of ["0", "-1", "999", "120001", "1e9", "x"])
      expect(load({ WS_DB_CONNECTION_TIMEOUT_MS: v }), v).toThrow(ConfigError);
    expect(load({ WS_DB_CONNECTION_TIMEOUT_MS: "1000" })().database.connectionTimeoutMillis).toBe(1000);
    expect(load({ WS_DB_CONNECTION_TIMEOUT_MS: "120000" })().database.connectionTimeoutMillis).toBe(120000);
  });
});
