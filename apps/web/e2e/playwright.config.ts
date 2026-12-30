import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import {
  E2E_ACCEPTANCE as acceptance,
  E2E_LOAD as load,
  e2ePart,
  e2ePartSpecs,
  listFiles,
} from "../../../tools/test-balance/index.mjs";

/**
 * NFR-07@PoC FR 1, criterion «Веб»: end-to-end tests in the Chromium and WebKit engines at a window 1280 px wide
 * (Firefox joins in PoC v2, owner decision 2026-11-12). Light theme only (П-25). CI runs only the chromium project
 * (owner, 2026-11-20: WebKit's system libraries stalled the job); WebKit stays here for local runs
 * (`--project=webkit`, after `playwright install webkit`). The stack — a fresh database, the
 * real API process and the production-like static build behind `vite preview` — starts once in global-setup.ts.
 *
 * Locally: build first (`pnpm --filter @willowsum/web e2e` does), with `DATABASE_URL` a PostgreSQL superuser URL.
 * `WS_E2E_CHROMIUM_PATH` points Chromium at a browser that is already installed (cloud sessions); CI installs its own.
 * `WS_E2E_PART` (`1/2`, `2/2`) runs one of two parts of equal recorded time (tools/test-balance), each on a stack of its
 * own; unset or `1/1` runs everything.
 */
const viewport = { width: 1280, height: 800 };
const chromiumPath = process.env["WS_E2E_CHROMIUM_PATH"];

// The acceptance walkthroughs (ACC-POC-*) import whole bank statements: on the shared job worker they starve the
// specs that run beside them (#1122, CI run 47377948806). They run after the other specs, one file at a time; one
// file alone: `--project=chromium-acceptance --no-deps`.
// A load spec leaves a backlog in that worker (1 200 transactions applied by a rule): the foreground jobs of every space go
// before the background ones, so ACC-POC-04's categories came 3.7 minutes late behind it (#1281). It runs last, after
// the walkthroughs.

// The specs of this part; the serial projects below run in the last one.
const part = e2ePart(process.env["WS_E2E_PART"]);
const here = fileURLToPath(new URL(".", import.meta.url));
const mine =
  part &&
  e2ePartSpecs(
    listFiles(here, ".spec.ts"),
    JSON.parse(readFileSync(`${here}spec-seconds.json`, "utf8")) as Record<string, number>,
    part,
  );
const serial = mine?.serial ?? true;
// A string testMatch is a glob and matches by suffix; an anchored path takes exactly the file.
const exactly = (spec: string) => new RegExp(`^${`${here}${spec}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

const chromiumProject = {
  name: "chromium",
  testIgnore: [acceptance, load],
  ...(mine ? { testMatch: mine.specs.map(exactly) } : {}),
  use: {
    ...devices["Desktop Chrome"],
    viewport,
    // CI's headless shell hints fonts and rounds every letter's width to whole pixels, so controls sized by their
    // text would measure differently than in a real browser.
    launchOptions: {
      args: ["--font-render-hinting=none"],
      ...(chromiumPath ? { executablePath: chromiumPath } : {}),
    },
  },
};
const webkitProject = {
  name: "webkit",
  use: { ...devices["Desktop Safari"], viewport },
};

const serialProjects = [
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
];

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
    chromiumProject,
    ...(serial && !process.env["CI"] ? [webkitProject] : []),
    ...(serial ? serialProjects : []),
  ],
});
