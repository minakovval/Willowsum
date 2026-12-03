// Synthetic package for apps/api/test/cicd02-coverage-gate.test.ts: the coverage gate of tools/ci-gates on a domain
// layer of two functions. The test gives the baseline file and an output folder; it runs one check file (half the
// lines covered) or both (all lines).
import { defineConfig } from "vitest/config";
import { coverageConfig, readBaseline } from "../../../../../tools/ci-gates/coverage.mjs";

const out = process.env.WS_FIXTURE_OUT ?? "";
const baseline = readBaseline(process.env.WS_FIXTURE_BASELINE ?? "");

export default defineConfig({
  cacheDir: `${out}/vite`,
  test: {
    environment: "node",
    include: ["checks/**/*.check.ts"],
    coverage: {
      ...coverageConfig("fixture", { env: { WS_COVERAGE: "1" }, baseline }),
      reportsDirectory: `${out}/coverage`,
    },
  },
});
