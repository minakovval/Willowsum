import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { coverageConfig } from "../../tools/ci-gates/coverage.mjs";
import { UNIT_HOOK_TIMEOUT_MS, UNIT_TEST_TIMEOUT_MS } from "../../tools/test-guards/budgets.mjs";

// Unit tests: no database, no network (ARC-05). Integration tests (*.it.test.ts) need PostgreSQL and run
// with vitest.integration.config.ts in the CI job `api`.
export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // A guard against a hanging test, not a speed requirement (tools/test-guards/budgets.mjs).
    testTimeout: UNIT_TEST_TIMEOUT_MS,
    hookTimeout: UNIT_HOOK_TIMEOUT_MS,
    // ARC-05: tests never reach the network (only this machine and the test database).
    setupFiles: [fileURLToPath(new URL("../../tools/test-guards/no-network.mjs", import.meta.url))],
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts", "test/**/*.test.ts"],
    exclude: ["**/*.it.test.ts", "**/*.s3.test.ts", "**/node_modules/**", "test/fixtures/**", "test/.tmp/**"],
    // CICD-02 FR 5, NFR-11 FR 3: domain ≥ 90 %, business logic (domain + application) ≥ 80 % of lines, never below the
    // baseline (tools/ci-gates/coverage-baseline.json); on in CI (`pnpm test` of the job web) or with WS_COVERAGE=1.
    coverage: coverageConfig("api"),
  },
});
