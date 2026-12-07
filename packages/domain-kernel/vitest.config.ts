import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { coverageConfig } from "../../tools/ci-gates/coverage.mjs";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // ARC-05: tests never reach the network (only this machine and the test database).
    setupFiles: [fileURLToPath(new URL("../../tools/test-guards/no-network.mjs", import.meta.url))],
    // CICD-02 FR 5: domain-layer line coverage ≥ 90 % and never below the baseline (tools/ci-gates); on in CI.
    coverage: coverageConfig("domain-kernel"),
  },
});
