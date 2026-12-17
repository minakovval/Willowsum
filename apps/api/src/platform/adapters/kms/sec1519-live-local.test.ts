import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../config/config.ts";
import { keyManagement } from "./index.ts";
import { noVault } from "./no-vault.ts";

/**
 * Security review of PR #1519 (ARC-06@beta FR 1; the second lock of the review of #141): a process in `live` mode
 * whose environment is not recognised as staging or production (a mislabelled `WS_TELEMETRY_ENVIRONMENT`, e.g.
 * `prod`) must not wrap space keys with the fixed-label master key, whose source is public. Before #1519 it failed
 * closed; #1519 made it the local fixed-label KMS. A local installation's own key file stays allowed.
 */
const base = {
  WS_DB_HOST: "localhost",
  WS_DB_NAME: "willowsum",
  WS_DB_PROBE_PASSWORD: ["synthetic", "synthetic", "synthetic"].join("-"),
  WS_DB_CONTEXT_PASSWORD: ["synthetic", "synthetic", "synthetic"].join("-"),
  WS_DB_PASSWORD_IDENTITY: ["synthetic", "synthetic", "synthetic"].join("-"),
};
const SPACE = "6f1c2a52-6d0e-4c43-9a43-1f0f5d2b9a10";

describe("sec1519: live mode outside a recognised deployment never gets the fixed-label master key", () => {
  for (const environment of ["prod", "local"]) {
    it(`WS_TELEMETRY_ENVIRONMENT=${environment} with WS_PROVIDER_MODE=live: the KMS fails closed`, async () => {
      const config = loadConfig(
        { ...base, WS_TELEMETRY_ENVIRONMENT: environment, WS_TELEMETRY: "off", WS_PROVIDER_MODE: "live" },
        "worker",
        ["identity"],
      );
      expect(config.deployed).toBe(false);
      // The same call main.ts makes.
      const kms = keyManagement(config.providerMode, noVault, {
        deployed: config.deployed,
        realData: config.kms.realData,
        createKeyFile: false,
      });
      await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "unavailable" });
      await expect(kms.wrap(randomBytes(32), { space: SPACE })).rejects.toMatchObject({
        kind: "unavailable",
      });
    });
  }
});
