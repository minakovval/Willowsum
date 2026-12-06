// Synthetic data-erasure queue rows (ARC-03 FR 6) for tests and staging; loaded by tools/synthetic. Never real data. Each
// space gets one finished «clear all data» job (ids only); the module publishes no events: outbox_events gets one
// dispatched row for the isolation check (test/isolation.it.test.ts).
import { defineSyntheticTable } from "@willowsum/synthetic";

export const synthetic = [
  defineSyntheticTable({
    table: "data_erasure.jobs",
    perHousehold: 1,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++) {
        const requestId = rng.uuid();
        yield {
          id: rng.uuid(),
          household_id: household.id,
          name: "data-erasure.clear-space",
          dedupe_key: requestId,
          payload: JSON.stringify({ requestId, timeZone: null }),
          heavy: "true",
          state: "done",
          attempts: "1",
          finished_at: "2026-10-15T10:00:00Z",
        };
      }
    },
  }),
  defineSyntheticTable({
    table: "data_erasure.outbox_events",
    perHousehold: 1,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++)
        yield {
          id: rng.uuid(),
          household_id: household.id,
          event_name: "data-erasure.synthetic-event",
          event_version: "1",
          payload: "{}",
          dispatched_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
];
