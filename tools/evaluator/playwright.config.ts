import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

/**
 * The evaluator's scenarios (AGENTS.md «Evaluator»; wave-4 rows 5–6): every `*.spec.ts` under `evaluator/` and nothing
 * outside it (apps/web/e2e has its own config). Run through `pnpm evaluator` (index.mjs), which starts the app the
 * way `pnpm local:dev` does and passes its address in WS_EVALUATOR_BASE_URL. Chromium at 1280 px, light theme, uk-UA
 * and Kyiv time, as apps/web/e2e (NFR-07, П-25). `WS_E2E_CHROMIUM_PATH` points at an installed Chromium.
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const baseURL = process.env["WS_EVALUATOR_BASE_URL"];
if (!baseURL) throw new Error("WS_EVALUATOR_BASE_URL is not set: run the scenarios with `pnpm evaluator`.");
const viewport = { width: 1280, height: 800 };
const chromiumPath = process.env["WS_E2E_CHROMIUM_PATH"];

export default defineConfig({
  testDir: path.resolve(process.env["WS_EVALUATOR_DIR"] || path.join(repoRoot, "evaluator")),
  testMatch: "**/*.spec.ts",
  outputDir: process.env["WS_EVALUATOR_OUTPUT_DIR"] || path.join(repoRoot, "infra/local/.state/evaluator/test-results"),
  fullyParallel: false,
  forbidOnly: Boolean(process.env["CI"]),
  retries: 0,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  use: {
    baseURL,
    colorScheme: "light",
    locale: "uk-UA",
    timezoneId: "Europe/Kyiv",
    viewport,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport,
        ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
      },
    },
  ],
});
