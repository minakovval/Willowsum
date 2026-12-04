// Fixture of run.it.mjs: a failing scenario, so the run must end with exit code 1.
import { expect, test } from "@playwright/test";

test("fixture: a failing scenario", () => {
  expect("evaluator").toBe("a failure on purpose");
});
