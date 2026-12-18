import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { PARSE_FILE_JOB } from "./job.ts";

it("IMP-08@main-flows FR 4: a parse job is read only with a boolean `initial` or none; a job queued before it still runs", () => {
  const ids = { batchId: randomUUID(), batchFileId: randomUUID(), parseId: randomUUID() };
  expect(PARSE_FILE_JOB.schema.safeParse(ids).success).toBe(true);
  expect(PARSE_FILE_JOB.schema.safeParse({ ...ids, initial: true }).success).toBe(true);
  for (const initial of ["true", 1, null]) {
    expect(PARSE_FILE_JOB.schema.safeParse({ ...ids, initial }).success).toBe(false);
  }
  expect(PARSE_FILE_JOB.schema.safeParse({ ...ids, initial: true, asStatement: true }).success).toBe(false);
});
