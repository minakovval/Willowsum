// Fixture of run.it.mjs: the app of `pnpm local:dev` answers at the base URL on the run's web port, and the synthetic
// statements of tools/synthetic are there.
import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

test("fixture: the app answers on the given port with synthetic statements", async ({ request, baseURL }) => {
  expect(new URL(baseURL!).port).toBe(process.env["WS_EVALUATOR_WEB_PORT"]);
  const meta = await request.get("/v1/meta");
  expect(meta.ok()).toBe(true);
  expect(existsSync(path.join(process.env["WS_EVALUATOR_SYNTHETIC_DIR"]!, "truth.json"))).toBe(true);
});
