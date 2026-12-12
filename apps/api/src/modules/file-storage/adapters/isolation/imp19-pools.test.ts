import { describe, expect, it } from "vitest";
import { PARSE_LIMITS } from "../../../file-parsers/adapters/isolation/run.ts";
import { INSPECTION_LIMITS, PARSE_CEILINGS } from "../../domain/index.ts";

/**
 * IMP-19@main-flows (owner, 2026-12-12, answer 3б): one parse worker per process; the upload inspection keeps 512 MiB
 * and 60 s. The inspection pool of 2 is the lead's decision (the owner named no number), pinned here so a change is seen.
 */
describe("IMP-19@main-flows: worker pools per process", () => {
  it("one parse worker per process; the upload inspection keeps its own pool of 2 at 512 MiB / 60 s", () => {
    expect(PARSE_LIMITS.concurrent).toBe(1);
    expect(PARSE_CEILINGS.concurrent).toBe(2);
    expect(INSPECTION_LIMITS).toEqual({ memoryMb: 512, timeoutMs: 60_000 });
  });
});
