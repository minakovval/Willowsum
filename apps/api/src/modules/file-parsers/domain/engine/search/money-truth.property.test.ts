// The right answer or an open question, never a silent wrong amount, sign or currency (ENG-03, ENG-06, ENG-07).
import { describe, expect, it } from "vitest";

import { generate, judged, judgeFile } from "./money-truth.test-helper.ts";

const FILES = Number(process.env["MONEY_TRUTH_FILES"] ?? 600);

describe("property: statements with a known truth about signs and currencies", () => {
  it(
    "ENG-03@engine, FR 5: nothing wrong is told silently, and ordinary files keep their proof",
    () => {
      const failed: string[] = [];
      let [ordinary, proven] = [0, 0];
      for (let seed = 1; seed <= FILES; seed++) {
        const file = generate(seed);
        if (!judged(file)) continue;
        const verdict = judgeFile(file);
        if (file.ordinary) ordinary++;
        if (verdict.proven) proven++;
        if (verdict.failures.length > 0) failed.push(`${seed} ${file.shape}: ${verdict.failures.join(", ")}`);
      }
      expect(failed.slice(0, 20)).toEqual([]);
      // A guard that opens everything would leave nothing proven.
      expect(ordinary).toBeGreaterThan(FILES / 20);
      expect(proven).toBeGreaterThan(ordinary);
    },
    Math.max(60_000, FILES * 20),
  );
});
