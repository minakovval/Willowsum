// A seeded run of the wide check: certain operations are true, a sound file adds up, a damaged one is never verified.
import { describe, expect, it } from "vitest";

import { generate, judgeFile } from "./recognition.test-helper.ts";

const SEEDS = 150;

describe("ENG-07@engine, FR 4: generated statements with a known truth", () => {
  const files = Array.from({ length: SEEDS }, (_, i) => generate(i + 1));
  const verdicts = files.map((file) => ({ file, ...judgeFile(file) }));

  it("ENG-07@engine, FR 4: nothing certain is wrong, no sound file is a mismatch, no damaged one is verified", () => {
    const failed = verdicts.flatMap(({ file, failures }, i) =>
      failures.length > 0 ? [`${i + 1} ${file.shape}: ${failures.join(", ")}`] : [],
    );
    expect(failed).toEqual([]);
  });

  it("ENG-07@engine, FR 2: most sound files are read, so the run checks something", () => {
    const sound = verdicts.filter(({ file }) => !file.broken);
    expect(sound.filter(({ status }) => status !== "asked").length).toBeGreaterThan(sound.length * 0.6);
    expect(sound.some(({ status }) => status === "verified")).toBe(true);
  });
});
