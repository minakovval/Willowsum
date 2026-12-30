import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { webBuildInfo } from "./build-info.ts";
import { UNIT_HOOK_TIMEOUT_MS, UNIT_TEST_TIMEOUT_MS } from "../../tools/test-guards/budgets.mjs";

export default defineConfig({
  // The footer's build info (build-info.ts), as vite.config.ts defines it; tests run without WS_VERSION / WS_COMMIT.
  define: { __WS_BUILD__: JSON.stringify(webBuildInfo({})) },
  test: {
    environment: "jsdom",
    globals: true,
    // A guard against a hanging test, not a speed requirement (tools/test-guards/budgets.mjs).
    testTimeout: UNIT_TEST_TIMEOUT_MS,
    hookTimeout: UNIT_HOOK_TIMEOUT_MS,
    // The browser end-to-end tests (e2e/*.spec.ts) run in Playwright, not here (NFR-07@PoC).
    exclude: [...configDefaults.exclude, "e2e/**"],
    // ARC-05: tests never reach the network (only this machine and the test database).
    setupFiles: [
      fileURLToPath(new URL("../../tools/test-guards/no-network.mjs", import.meta.url)),
      // jsdom's own user agent is no browser we support (NFR-07@PoC EC1): tests run as a supported desktop Chrome.
      fileURLToPath(new URL("./src/browser/test-user-agent.ts", import.meta.url)),
    ],
  },
});
