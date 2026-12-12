import { describe, expect, it } from "vitest";
import { BATCH_LIMITS } from "./batch.ts";

describe("IMP-19@PoC technical ceilings of a batch", () => {
  it("IMP-19@PoC FR 2: a batch is up to 600 MB and 50 files, the same for every plan", () => {
    expect(BATCH_LIMITS).toEqual({ files: 50, bytes: 600 * 1024 * 1024 });
  });
});
