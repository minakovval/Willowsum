// The money of the search over random synthetic statements with a known truth (ENG-06 FR 9; IMP-06 FR 3).
import { describe, expect, it } from "vitest";

import { check, type Failure } from "./money-statements.test-helper.ts";

const SEED = 1;
const RUNS = 150;

const INVARIANTS: readonly [Failure, string][] = [
  ["a", "no wrong currency or amount without an open question"],
  ["b", "the number of a purchase is never an amount of the account"],
  ["c", "operations and report hold every record"],
  ["d", "the truth is reached by answers"],
  ["e", "a variant reads exactly what it shows"],
  ["f", "a file that asks for no review has no wrong currency or amount"],
  ["g", "a purchase offered for a rate is the truth's, with its sign"],
];

describe("money of the search, random statements", () => {
  const checked = Array.from({ length: RUNS }, (_, i) => ({ seed: SEED + i, ...check(SEED + i) }));
  it.each(INVARIANTS)("ENG-06@engine FR 9 (%s): %s", (invariant) => {
    const failed = checked.flatMap(({ seed, failures }) =>
      failures.filter((f) => f.invariant === invariant).map((f) => `${seed}: ${f.note}`),
    );
    expect(failed.slice(0, 10)).toEqual([]);
  });
});
