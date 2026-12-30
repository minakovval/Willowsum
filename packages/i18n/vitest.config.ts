import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { UNIT_HOOK_TIMEOUT_MS, UNIT_TEST_TIMEOUT_MS } from "../../tools/test-guards/budgets.mjs";

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    // A guard against a hanging test, not a speed requirement (tools/test-guards/budgets.mjs).
    testTimeout: UNIT_TEST_TIMEOUT_MS,
    hookTimeout: UNIT_HOOK_TIMEOUT_MS,
    // ARC-05: tests never reach the network (only this machine and the test database).
    setupFiles: [fileURLToPath(new URL("../../tools/test-guards/no-network.mjs", import.meta.url))],
  },
});
