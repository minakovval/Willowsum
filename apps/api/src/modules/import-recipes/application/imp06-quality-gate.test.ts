import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { judgeQuality, qualityRunOfCorpus, type QualityRun } from "./quality-gate.ts";

const run = (profiles: [number, number], over: Partial<QualityRun> = {}): QualityRun => ({
  silentCritical: 0,
  reconciliation: { correct: 98, ofCount: 100 },
  profiles: { correct: profiles[0], ofCount: profiles[1] },
  ...over,
});

describe("IMP-06@PoC v2 AC15: the quality gate of the regression run", () => {
  it("IMP-06@PoC v2 AC15: precision 94 % against 95 % in the previous release fails the check", () => {
    const verdict = judgeQuality(run([94, 100]), run([95, 100]));
    expect(verdict).toEqual({ passed: false, failures: ["profiles-regressed"] });
  });

  it("IMP-06@PoC v2 AC15: equal or better precision above the floor passes; the first release has only the floors", () => {
    expect(judgeQuality(run([95, 100]), run([95, 100])).passed).toBe(true);
    expect(judgeQuality(run([190, 200]), run([94, 100])).passed).toBe(true);
    expect(judgeQuality(run([93, 100]), null).passed).toBe(true);
  });

  it("IMP-06@PoC v2 AC15: below 93 % fails even without a previous release; so do a silent error and 96 % reconciliation", () => {
    expect(judgeQuality(run([92, 100]), null).failures).toEqual(["profiles-below-floor"]);
    expect(judgeQuality(run([95, 100], { silentCritical: 1 }), null).failures).toEqual(["silent-critical"]);
    expect(
      judgeQuality(run([95, 100], { reconciliation: { correct: 96, ofCount: 100 } }), null).failures,
    ).toEqual(["reconciliation-below-floor"]);
    expect(judgeQuality(run([95, 100], { reconciliation: { correct: 97, ofCount: 100 } }), null).passed).toBe(
      true,
    );
  });

  it("IMP-06@PoC v2 AC15: an empty measurement is not a pass", () => {
    expect(judgeQuality(run([0, 0]), null).passed).toBe(false);
  });
});

describe("IMP-06@PoC v2 AC15: the gate in the IMP-10 corpus CI step", () => {
  const API = new URL("../../../../", import.meta.url).pathname;
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [`${API}scripts/check-import-library.ts`, ...args], {
      encoding: "utf8",
      env: { PATH: process.env["PATH"] ?? "" },
    });

  it("IMP-06@PoC v2 AC15: the corpus run is counted from the regression results", () => {
    const run3 = qualityRunOfCorpus([
      { problems: [], silent: 0 },
      { problems: [{}], silent: 1 },
      { problems: [], silent: 0 },
    ]);
    expect(run3).toMatchObject({ silentCritical: 1, profiles: { correct: 2, ofCount: 3 } });
    expect(judgeQuality(run3, null).passed).toBe(false);
  });

  it(
    "IMP-06@PoC v2 AC15: the CI step passes on the library as it is and reports the gate",
    { timeout: 30_000 },
    () => {
      const ok = run();
      expect(ok.status, ok.stderr).toBe(0);
      expect(ok.stdout).toContain("quality gate: passed");
    },
  );

  it(
    "IMP-06@PoC v2 AC15: a regression below the threshold turns the CI step red (exit 1, not a warning)",
    { timeout: 30_000 },
    () => {
      const root = mkdtempSync(join(tmpdir(), "imp06-gate-"));
      try {
        cpSync(`${API}import-library`, root, { recursive: true });
        const file = join(root, "samples/synthetic-test.expected.json");
        const rows = [{ row: 1, date: "2000-01-01", amount: "9999.99", currency: "XXX" }];
        writeFileSync(file, JSON.stringify({ rows }));
        const bad = run("--root", root);
        expect(bad.status).toBe(1);
        expect(bad.stdout).toContain("quality gate: FAILED");
        expect(bad.stderr).toContain("QUALITY_GATE_FAILED");
        expect(bad.stderr).toContain("profiles-below-floor");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});
