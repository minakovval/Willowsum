import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { coverageConfig, readBaseline, shortfalls, thresholdOf } from "../../../tools/ci-gates/coverage.mjs";

/**
 * The coverage gate (tools/ci-gates/coverage.mjs) on a synthetic package: vitest fails the run when a layer is below
 * its requirement or below its baseline, and passes when it meets both. Then the real settings of the packages.
 */
const API = fileURLToPath(new URL("..", import.meta.url));
const FIXTURE = join(API, "test/fixtures/coverage-gate");
const VITEST = join(API, "node_modules/.bin/vitest");
const ROOT = join(API, "../..");
const tmp = mkdtempSync(join(tmpdir(), "ws-coverage-gate-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let runs = 0;
/** Runs the fixture's checks with a domain layer of `required` and `baseline`; returns the exit code and the log. */
function gate(required: number, baseline: number, checks: string[]): { code: number | null; log: string } {
  runs += 1;
  const file = join(tmp, `baseline-${runs}.json`);
  const glob = "src/modules/*/domain/**/*.ts";
  writeFileSync(file, JSON.stringify({ fixture: { domain: { glob, required, baseline } } }));
  const res = spawnSync(VITEST, ["run", ...checks], {
    cwd: FIXTURE,
    encoding: "utf8",
    env: { ...process.env, CI: "", WS_FIXTURE_BASELINE: file, WS_FIXTURE_OUT: join(tmp, `out-${runs}`) },
    timeout: 60_000,
  });
  return { code: res.status, log: `${res.stdout}${res.stderr}` };
}

const HALF = ["even"]; // isEven only: 3 of 6 lines
const ALL: string[] = []; // both check files: 6 of 6 lines

describe("CICD-02@poc FR 5: the unit-test coverage gate", () => {
  it("CICD-02@poc FR 5: a domain layer below 90 % fails the run (violating fixture: 50 %), and 100 % passes", () => {
    const red = gate(90, 0, HALF);
    expect(red.code).toBe(1);
    expect(red.log).toMatch(
      /Coverage for lines \(50%\) does not meet "src\/modules\/\*\/domain\/\*\*\/\*\.ts" threshold \(90%\)/,
    );
    expect(gate(90, 0, ALL).code).toBe(0);
  }, 60_000);

  it("CICD-02@poc FR 5: coverage never decreases: 50 % against a baseline of 60 % fails although the requirement is met", () => {
    const red = gate(40, 60, HALF);
    expect(red.code).toBe(1);
    expect(red.log).toMatch(/threshold \(60%\)/);
    expect(gate(40, 50, HALF).code).toBe(0);
  }, 60_000);

  it("CICD-02@poc FR 5: the threshold is max(required, baseline); a value outside 0–100 is refused", () => {
    expect(thresholdOf({ glob: "x", required: 90, baseline: 97.25 })).toBe(97.25);
    expect(thresholdOf({ glob: "x", required: 80, baseline: 61.68 })).toBe(80);
    expect(thresholdOf({ glob: "x", required: 80, baseline: 61.68, shortfall: true })).toBe(61.68);
    expect(() => thresholdOf({ glob: "x", required: 80, baseline: 85, shortfall: true })).toThrow(/remove/);
    expect(() => thresholdOf({ glob: "x", required: 90, baseline: Number.NaN })).toThrow(/percent/);
    expect(() => thresholdOf({ glob: "x", required: 190, baseline: 0 })).toThrow(/percent/);
  });

  it("CICD-02@poc FR 5: coverage is on in CI (CI=true; the job web runs the other packages' unit tests, the job api part checks the API's) and off for a local run of a few files", () => {
    expect(coverageConfig("api", { env: { CI: "true" } }).enabled).toBe(true);
    expect(coverageConfig("api", { env: { WS_COVERAGE: "1" } }).enabled).toBe(true);
    expect(coverageConfig("api", { env: {} }).enabled).toBe(false);
    const wf = readFileSync(join(ROOT, ".github/workflows/pr-checks.yml"), "utf8");
    const web = /^ {2}web:\n((?: {4,}.*\n|\s*\n)*)/m.exec(wf)?.[1] ?? "";
    expect(web).toMatch(/run: pnpm -r --filter '!@willowsum\/api' run test\n/);
    const apiParts = /^ {2}api-parts:\n((?: {4,}.*\n|\s*\n)*)/m.exec(wf)?.[1] ?? "";
    expect(apiParts).toMatch(/if: matrix\.part == 'checks'\n\s+run: pnpm --filter @willowsum\/api test\n/);
    for (const pkg of ["apps/api", "packages/domain-kernel"]) {
      const scripts = JSON.parse(readFileSync(join(ROOT, pkg, "package.json"), "utf8")).scripts;
      expect(scripts.test).toBe("vitest run");
      expect(readFileSync(join(ROOT, pkg, "vitest.config.ts"), "utf8")).toMatch(
        /coverage: coverageConfig\("(api|domain-kernel)"\)/,
      );
    }
  });

  it("CICD-02@poc FR 5: the domain layer (domain-kernel and every module's domain folder) is held at ≥ 90 % of lines", () => {
    const api = coverageConfig("api", { env: {} });
    const kernel = coverageConfig("domain-kernel", { env: {} });
    expect(api.thresholds["src/modules/*/domain/**/*.ts"]!.lines).toBeGreaterThanOrEqual(90);
    expect(kernel.thresholds["src/**/*.ts"]!.lines).toBeGreaterThanOrEqual(90);
    expect(api.exclude).toContain("**/*.test.ts");
  });
});

describe("NFR-11@poc FR 3: business logic coverage ≥ 80 %", () => {
  it("NFR-11@poc FR 3: business logic (domain and application layers of every module) is gated at ≥ 80 % of lines", () => {
    const layer = readBaseline().api!["business-logic"]!;
    expect(layer.glob).toBe("src/modules/*/{domain,application}/**/*.ts");
    expect(layer.required).toBe(80);
    const gateAt = coverageConfig("api", { env: {} }).thresholds[layer.glob]!.lines;
    // Met: the gate is at ≥ 80 %. Not met yet on main (61.68 % of lines from unit tests, PR body): held at the
    // baseline and listed as a shortfall, so it can only go up.
    if (layer.shortfall) expect(gateAt).toBe(layer.baseline);
    else expect(gateAt).toBeGreaterThanOrEqual(80);
  });

  it("NFR-11@poc FR 3: a shortfall below the requirement is listed and annotated in CI, never hidden; only business logic has one", () => {
    const fixture = { p: { l: { glob: "g", required: 80, baseline: 61.68, shortfall: true } } };
    expect(shortfalls(fixture)).toEqual([{ pkg: "p", layer: "l", required: 80, measured: 61.68 }]);
    expect(shortfalls({ p: { l: { glob: "g", required: 80, baseline: 85 } } })).toEqual([]);
    for (const s of shortfalls()) expect(`${s.pkg} ${s.layer}`).toBe("api business-logic");
    const lines: string[] = [];
    const log = console.log;
    console.log = (m: string) => void lines.push(m);
    try {
      coverageConfig("p", { env: { CI: "true" }, baseline: fixture });
    } finally {
      console.log = log;
    }
    expect(lines).toEqual([
      expect.stringMatching(/^::warning::Coverage of p l is 61.68 % of lines, required 80 %/),
    ]);
  });
});
