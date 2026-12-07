import { defineConfig, devices } from "@playwright/test";

/**
 * NFR-07@PoC FR 1, criterion «Веб»: end-to-end tests in the Chromium and WebKit engines at a window 1280 px wide
 * (Firefox joins in PoC v2, owner decision 2026-11-12). Light theme only (П-25). CI runs only the chromium project
 * (owner, 2026-11-20: WebKit's system libraries stalled the job); WebKit stays here for local runs
 * (`--project=webkit`, after `playwright install webkit`). The stack — a fresh database, the
 * real API process and the production-like static build behind `vite preview` — starts once in global-setup.ts.
 *
 * Locally: build first (`pnpm --filter @willowsum/web e2e` does), with `DATABASE_URL` a PostgreSQL superuser URL.
 * `WS_E2E_CHROMIUM_PATH` points Chromium at a browser that is already installed (cloud sessions); CI installs its own.
 */
const viewport = { width: 1280, height: 800 };
const chromiumPath = process.env["WS_E2E_CHROMIUM_PATH"];

// The acceptance walkthroughs (ACC-POC-*) import whole bank statements: on the shared job worker they starve the
// specs that run beside them (#1122, CI run 47377948806). They run after the other specs, one file at a time; one
// file alone: `--project=chromium-acceptance --no-deps`.
const acceptance = /acc-poc-.*\.spec\.ts$/;
// A load spec leaves a backlog in that worker (1 200 transactions applied by a rule): the foreground jobs of every space go
// before the background ones, so ACC-POC-04's categories came 3.7 minutes late behind it (#1281). It runs last, after
// the walkthroughs.
const load = /\.load\.spec\.ts$/;

const chromiumProject = {
  name: "chromium",
  testIgnore: [acceptance, load],
  use: {
    ...devices["Desktop Chrome"],
    viewport,
    ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
  },
};
const webkitProject = {
  name: "webkit",
  use: { ...devices["Desktop Safari"], viewport },
};

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  globalSetup: "./global-setup.ts",
  fullyParallel: false,
  forbidOnly: Boolean(process.env["CI"]),
  retries: 0,
  workers: process.env["CI"] ? 2 : 1,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env["CI"] ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    colorScheme: "light",
    locale: "uk-UA",
    timezoneId: "Europe/Kyiv",
    viewport,
    trace: "retain-on-failure",
    // The stack serves HTTPS with a certificate made for this run (global-setup.ts).
    ignoreHTTPSErrors: true,
  },
  projects: [
    ...(process.env["CI"] ? [chromiumProject] : [chromiumProject, webkitProject]),
    {
      name: "chromium-acceptance",
      use: chromiumProject.use,
      testMatch: acceptance,
      dependencies: ["chromium"],
      workers: 1,
    },
    {
      name: "chromium-load",
      use: chromiumProject.use,
      testMatch: load,
      dependencies: ["chromium-acceptance"],
      workers: 1,
    },
  ],
});
