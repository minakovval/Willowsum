import { expect, it } from "vitest";
import { PARSE_LIMITS } from "../../../file-parsers/index.ts";
import { PARSE_FILE_JOB, PARSE_HISTORY_JOB } from "./job.ts";

it("IMP-19@main-flows FR 2: a parse job's lease outlives the parse ceiling", () => {
  for (const job of [PARSE_FILE_JOB, PARSE_HISTORY_JOB]) {
    expect(job.leaseMs).toBeGreaterThan(PARSE_LIMITS.timeoutMs);
  }
});
