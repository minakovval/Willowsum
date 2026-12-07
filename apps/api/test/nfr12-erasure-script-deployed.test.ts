import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { apiDir, realModules } from "./real-modules.ts";

/**
 * NFR-12@PoC FR 3 (#505 item 2): the owner's erasure script refuses to run in a deployed environment without object
 * storage, so no stored file is left behind. The refusal comes before any database connection (synthetic settings).
 */
const password = "synthetic-synthetic-synthetic";

describe("NFR-12@PoC FR 3: the erasure script without object storage", () => {
  it("NFR-12@PoC FR 3: a deployed run without WS_S3_ENDPOINT exits 1 naming the variable, before any connection", () => {
    const result = spawnSync(process.execPath, [path.join(apiDir, "scripts/erasure.ts"), "status"], {
      cwd: apiDir,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        PATH: process.env["PATH"],
        DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
        WS_DB_HOST: "127.0.0.1",
        WS_DB_PORT: "1",
        WS_DB_NAME: "none",
        WS_DB_SSL: "false",
        WS_DB_PROBE_PASSWORD: password,
        WS_DB_CONTEXT_PASSWORD: password,
        WS_TELEMETRY_ENVIRONMENT: "production",
        WS_TELEMETRY: "off",
        WS_PROVIDER_MODE: "live",
        ...Object.fromEntries(
          realModules.map((m) => [`WS_DB_PASSWORD_${m.replaceAll("-", "_").toUpperCase()}`, password]),
        ),
      },
    });
    expect(result.stderr).toContain("WS_S3_ENDPOINT");
    expect(result.status).toBe(1);
    // The child compiles the whole module graph before it refuses: measured 1.0 s CPU alone, 2.2 s in the full api
    // suite on a loaded 4-core host, so vitest's default 5 s limit left no margin. The limit equals the child's own.
  }, 60_000);
});
