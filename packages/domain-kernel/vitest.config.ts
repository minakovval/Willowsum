import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { coverageConfig } from "../../tools/ci-gates/coverage.mjs";
import { UNIT_HOOK_TIMEOUT_MS, UNIT_TEST_TIMEOUT_MS } from "../../tools/test-guards/budgets.mjs";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // A guard against a hanging test, not a speed requirement (tools/test-guards/budgets.mjs).
    testTimeout: UNIT_TEST_TIMEOUT_MS,
    hookTimeout: UNIT_HOOK_TIMEOUT_MS,
    // ARC-05: tests never reach the network (only this machine and the test database).
    setupFiles: [fileURLToPath(new URL("../../tools/test-guards/no-network.mjs", import.meta.url))],
    // CICD-02 FR 5: domain-layer line coverage ≥ 90 % and never below the baseline (tools/ci-gates); on in CI.
    coverage: coverageConfig("domain-kernel"),
  },
});
