import { describe, expect, it } from "vitest";
import { judgeQuality, type QualityRun } from "./quality-gate.ts";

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
