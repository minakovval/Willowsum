import { z } from "zod";
import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { defineJob, enqueueJob } from "../../../../platform/queue/index.ts";

/** Lease of a run: erasing a big space takes longer than the default five minutes of a light job. */
const CLEAR_LEASE_MS = 30 * 60 * 1000;

const clearSchema = z.strictObject({
  /** The request in the erasure log (ids only). */
  requestId: z.uuid(),
  /** The IANA time zone the cleared space had, for the fresh one; the household record is gone by the retry. */
  timeZone: z.string().max(64).nullable(),
});

/**
 * «Clear all data» (NFR-12 / ACC-07) as a heavy job in the data-erasure queue, keyed by the household of the space being
 * cleared (the queue's row policy). Idempotent: every erasure step is, and the fresh space is made once. Dead after 8
 * attempts, put back daily (`requeueDeadClearJobs`).
 */
export const CLEAR_SPACE_JOB = defineJob({
  name: "data-erasure.clear-space",
  schema: clearSchema,
  heavy: true,
  leaseMs: CLEAR_LEASE_MS,
});

export type ClearSpacePayload = z.infer<typeof clearSchema>;

/** Enqueues the run of a request in the caller's space; the same request twice is one job. */
export function enqueueClearSpace(q: HouseholdQueryRunner, payload: ClearSpacePayload): Promise<boolean> {
  return enqueueJob(q, CLEAR_SPACE_JOB, payload.requestId, payload);
}
