import { describe, expect, it } from "vitest";
import { RESTORE_JOB } from "./job.ts";

/** IMP-16@PoC AC3 with the privacy rule (AGENTS.md): the restore job's payload carries ids only, never a value of a file. */
describe("IMP-16@PoC AC3: the restore job's payload", () => {
  it("IMP-16@PoC AC3: the payload of «import-sessions.restore-skipped» is the batch id only — another field or a non-id is refused", () => {
    const batchId = "00000000-0000-4000-8000-0000000000b1";
    expect(RESTORE_JOB.schema.safeParse({ batchId }).success).toBe(true);
    expect(RESTORE_JOB.schema.safeParse({ batchId, description: "Синтетичний рядок 3" }).success).toBe(false);
    expect(RESTORE_JOB.schema.safeParse({ batchId: "Синтетичний рядок 3" }).success).toBe(false);
  });
});
