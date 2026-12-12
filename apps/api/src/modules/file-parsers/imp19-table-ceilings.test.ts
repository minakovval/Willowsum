import { describe, expect, it } from "vitest";
import { TABLE_LIMITS } from "./domain/table.ts";

describe("IMP-19@PoC technical ceilings of a file's rows", () => {
  it("IMP-19@PoC FR 2: a file is up to 100 000 rows, the same for every plan", () => {
    expect(TABLE_LIMITS.maxRows).toBe(100_000);
  });
});
