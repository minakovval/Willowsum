// Synthetic reports (ARC-03 FR 6) for tests and staging; loaded by tools/synthetic. Never real data.
// One state row per snapshot kind: net worth current, history stale since a fixed moment, report current; the refresh
// job (ARC-04) of the stale one is done; the module publishes no events: outbox_events gets one dispatched row for the
// isolation check.
import { defineSyntheticTable } from "@willowsum/synthetic";

const KINDS = ["net-worth", "history", "report"] as const;

export const synthetic = [
  defineSyntheticTable({
    table: "reports.snapshot_states",
    perHousehold: KINDS.length,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++) {
        const kind: string = KINDS[i % KINDS.length] ?? "report";
        const stale = kind === "history";
        yield {
          household_id: household.id,
          kind,
          stale_since: stale ? "2026-10-15T10:00:00Z" : null,
          changed_at: stale ? "2026-10-15T10:00:30Z" : null,
          computed_at: "2026-10-15T09:00:00Z",
        };
      }
    },
  }),
  defineSyntheticTable({
    table: "reports.jobs",
    perHousehold: 1,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++)
        yield {
          id: rng.uuid(),
          household_id: household.id,
          name: "reports.refresh-snapshots",
          dedupe_key: `refresh:${rng.uuid()}`,
          payload: "{}",
          state: "done",
          attempts: "1",
          finished_at: "2026-10-15T10:01:00Z",
        };
    },
  }),
  defineSyntheticTable({
    table: "reports.outbox_events",
    perHousehold: 1,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++)
        yield {
          id: rng.uuid(),
          household_id: household.id,
          event_name: "reports.synthetic-event",
          event_version: "1",
          payload: "{}",
          dispatched_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
];
