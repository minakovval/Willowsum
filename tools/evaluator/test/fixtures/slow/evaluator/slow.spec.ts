// Fixture of run.it.mjs: a scenario that runs long enough for the test to stop the run with SIGTERM.
import { test } from "@playwright/test";

test("fixture: a long scenario", async () => {
  test.setTimeout(120_000);
  await new Promise((resolve) => setTimeout(resolve, 90_000));
});
