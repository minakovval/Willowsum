import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, requireVault } from "./config.ts";

/** ARC-06@beta FR 1, CICD-12@cloud FR 4: the vault's settings, and that configuration alone cannot select the live KMS. */
const BASE = {
  WS_DB_HOST: "localhost",
  WS_DB_NAME: "willowsum",
  WS_DB_PROBE_PASSWORD: "probe-secret-value-0001",
  WS_DB_CONTEXT_PASSWORD: "context-secret-value-01",
};
const VAULT = {
  WS_KMS_KEY_ID: "ocid1.key.test.synthetic-master",
  WS_KMS_CRYPTO_ENDPOINT: "https://abc-crypto.kms.eu-test-1.oraclecloud.com",
  WS_KMS_MANAGEMENT_ENDPOINT: "https://abc-management.kms.eu-test-1.oraclecloud.com",
};
const LIVE = {
  WS_PROVIDER_MODE: "live",
  WS_MAIL_API_KEY: "re_synthetic_key_value_01",
  WS_MAIL_FROM: "Willowsum <no-reply@example.test>",
  WS_CAPTCHA_SECRET: "captcha-synthetic-value-01",
  WS_WEB_ORIGIN: "https://app.example.test",
  WS_ALLOWED_ORIGINS: "https://app.example.test",
  WS_SIGNUP_ALLOWLIST: "owner@example.test",
};
const PRODUCTION = { ...BASE, ...LIVE, WS_TELEMETRY_ENVIRONMENT: "production", WS_TELEMETRY: "off" };

const problems = (env: Record<string, string>, role = "api"): string[] => {
  try {
    loadConfig(env, role, []);
    return [];
  } catch (error) {
    return (error as ConfigError).message.match(/WS_[A-Z_]+/g) ?? [];
  }
};

describe("ARC-06@beta FR 1: the vault's settings in the configuration", () => {
  it("ARC-06@beta FR 1: a production process in live mode takes the key's id and the two endpoints, and nothing else", () => {
    for (const role of ["api", "worker", "scheduler"]) {
      expect(problems({ ...PRODUCTION, ...VAULT }, role), role).toEqual([]);
    }
    expect(loadConfig({ ...PRODUCTION, ...VAULT }, "api", []).kms.vault).toEqual({
      keyId: VAULT.WS_KMS_KEY_ID,
      cryptoEndpoint: VAULT.WS_KMS_CRYPTO_ENDPOINT,
      managementEndpoint: VAULT.WS_KMS_MANAGEMENT_ENDPOINT,
    });
  });

  it("ARC-06@beta FR 1: the three come all together; a deployed live process without them does not start, naming the variables only", () => {
    for (const name of Object.keys(VAULT)) {
      const rest = Object.fromEntries(Object.entries(VAULT).filter(([key]) => key !== name));
      expect(problems({ ...PRODUCTION, ...rest }), name).toEqual([name]);
    }
    const bare = loadConfig(PRODUCTION, "api", []);
    expect(() => requireVault(bare)).toThrow(ConfigError);
    try {
      requireVault(bare);
    } catch (error) {
      expect((error as Error).message).toBe(
        "Configuration error: missing or invalid WS_KMS_CRYPTO_ENDPOINT, WS_KMS_KEY_ID, WS_KMS_MANAGEMENT_ENDPOINT",
      );
    }
    expect(requireVault(loadConfig({ ...PRODUCTION, ...VAULT }, "api", [])).keyId).toBe(VAULT.WS_KMS_KEY_ID);
  });

  it("ARC-06@beta FR 1: config cannot select the live KMS outside a deployed process: local and CI refuse the vault's settings", () => {
    for (const env of [BASE, { ...BASE, WS_PROVIDER_MODE: "test" }, { ...BASE, ...LIVE }]) {
      expect(problems({ ...env, ...VAULT }), JSON.stringify(Object.keys(env))).toEqual(
        Object.keys(VAULT).sort(),
      );
    }
    expect(loadConfig(BASE, "api", []).kms.vault).toBeUndefined();
  });

  it("ARC-06@beta FR 1: a deployed process that is not in live mode is refused by the provider-mode rule and takes no vault", () => {
    const env = { ...PRODUCTION, WS_PROVIDER_MODE: "test", ...VAULT };
    expect(problems(env)).toEqual(expect.arrayContaining(["WS_PROVIDER_MODE", "WS_KMS_KEY_ID"]));
    expect(problems(env, "worker")).toEqual(expect.arrayContaining(["WS_KMS_KEY_ID"]));
  });

  it("CICD-12@cloud FR 4: the endpoints are https hosts of Oracle Cloud and the key id is a key OCID; anything else is refused", () => {
    const bad: Record<string, string>[] = [
      { WS_KMS_CRYPTO_ENDPOINT: "http://abc-crypto.kms.eu-test-1.oraclecloud.com" },
      { WS_KMS_CRYPTO_ENDPOINT: "https://evil.example.test" },
      { WS_KMS_CRYPTO_ENDPOINT: "https://abc.oraclecloud.com.evil.test" },
      // Split so the NFR-15 address guard does not read the user-info part as an e-mail address.
      { WS_KMS_CRYPTO_ENDPOINT: "https://user:pw" + "@abc.kms.eu-test-1.oraclecloud.com" },
      { WS_KMS_CRYPTO_ENDPOINT: "https://abc.kms.eu-test-1.oraclecloud.com/path?x=1" },
      { WS_KMS_MANAGEMENT_ENDPOINT: "https://localhost" },
      { WS_KMS_KEY_ID: "ocid1.vault.test.synthetic" },
      { WS_KMS_KEY_ID: "master key" },
    ];
    for (const change of bad) {
      expect(problems({ ...PRODUCTION, ...VAULT, ...change }), JSON.stringify(change)).toEqual(
        Object.keys(change),
      );
    }
  });

  it("CICD-12@cloud FR 4: no variable of the configuration holds a credential for the cloud: an API key is not accepted", () => {
    // The vault is reached as the instance principal; a key given by the environment is simply not read.
    const config = loadConfig(
      { ...PRODUCTION, ...VAULT, WS_OCI_API_KEY: "-----BEGIN PRIVATE KEY-----", WS_OCI_PRIVATE_KEY: "x" },
      "api",
      [],
    );
    expect(JSON.stringify(config)).not.toMatch(/PRIVATE KEY|WS_OCI/);
  });
});
