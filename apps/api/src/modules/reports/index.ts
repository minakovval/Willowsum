// Public interface of the reports module (ARC-01 FR 2). Other modules import only this file.
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import type { WorkerQueue } from "../../platform/queue/index.ts";
import { entryRecorded } from "../ledger/index.ts";
import { readSnapshot, snapshotCalculators, type SnapshotSources } from "./application/index.ts";
import type { SnapshotKind } from "./domain/index.ts";
import {
  createReportsRecovery,
  databaseSnapshotStore,
  eraseHouseholdReports,
  reportsSubscriptions,
  reportsWorkerQueue,
} from "./adapters/index.ts";

export const reportsModule = defineModule({
  name: "reports",
  publishes: [],
  consumes: [entryRecorded],
});

export { createReportsRecovery, reportsSubscriptions };
export type { SnapshotSources } from "./application/index.ts";
export type { NetWorthAccount, ReportedSum } from "./application/index.ts";
export type { SnapshotKind } from "./domain/index.ts";

/**
 * The worker's reports queue (src/wiring.ts): the ledger's events mark the space's snapshots stale, and the refresh job
 * recomputes them within 5 minutes (ARC-10@accounts FR 2). `sources` is what the calculators read, wired from the
 * public interfaces of accounts, ledger, fx-rates and household.
 */
export function createReportsWorkerQueue(db: ModuleDatabase, sources: SnapshotSources): WorkerQueue {
  return reportsWorkerQueue(db, snapshotCalculators(sources));
}

/** A snapshot as a read gets it: `value` is null while none has been computed; `stale` — a change is being applied. */
export interface SnapshotRead {
  readonly available: boolean;
  readonly stale: boolean;
  readonly computedAt: Date | null;
  readonly value: unknown;
}

/** The heavy summaries are read from here, never computed in a request (ARC-10@accounts FR 2). One space per call. */
export interface SnapshotReader {
  read(householdId: string, kind: SnapshotKind): Promise<SnapshotRead>;
}

/** `db` is the reports module's own database (`ModuleDatabases.for("reports")`). */
export function createSnapshotReader(db: ModuleDatabase): SnapshotReader {
  return {
    read: (householdId, kind) =>
      db.inHousehold(householdId, (q) => readSnapshot(databaseSnapshotStore(q), { householdId, kind })),
  };
}

/** Erasure of a space's reports (NFR-12@PoC FR 3): the owner's erasure script only (module data-erasure). */
export interface ReportsErasure {
  eraseHousehold(householdId: string): Promise<{ readonly states: number; readonly jobs: number }>;
}

/** `db` is the reports module's own database (`ModuleDatabases.for("reports")`). */
export function createReportsErasure(db: ModuleDatabase): ReportsErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdReports(db, householdId) };
}
