// Public interface of the reports module (ARC-01 FR 2). Other modules import only this file.
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import type { WorkerQueue } from "../../platform/queue/index.ts";
import { netWorthAccountsChanged } from "../accounts/index.ts";
import { entryRecorded } from "../ledger/index.ts";
import { categoriesChanged } from "../categorization/index.ts";
import { transactionPairingChanged } from "../transactions/index.ts";
import { pairsChanged } from "../transfer-matching/index.ts";
import { readSnapshot, snapshotCalculators, valueDate, type SnapshotSources } from "./application/index.ts";
import type { SnapshotKind } from "./domain/index.ts";
import {
  createReportsRatesRefresh,
  createReportsRecovery,
  databaseSnapshotStore,
  eraseHouseholdReports,
  reportsSubscriptions,
  reportsWorkerQueue,
} from "./adapters/index.ts";

export const reportsModule = defineModule({
  name: "reports",
  publishes: [],
  consumes: [
    entryRecorded,
    netWorthAccountsChanged,
    categoriesChanged,
    pairsChanged,
    transactionPairingChanged,
  ],
});

export { createReportsRatesRefresh, createReportsRecovery, reportsSubscriptions };
export type { SnapshotSources } from "./application/index.ts";
export type { DayHoldings, HistoryValue, Holding, NetWorthValue, ReportedSum } from "./application/index.ts";
export type { SnapshotKind } from "./domain/index.ts";

/**
 * The worker's reports queue (src/wiring.ts): the events of the ledger and accounts and the end of the space's day mark
 * its snapshots stale, and the refresh job
 * recomputes them within 5 minutes (ARC-10@accounts FR 2). `sources` is what the calculators read, wired from the
 * public interfaces of accounts, ledger, fx-rates and household.
 */
export function createReportsWorkerQueue(db: ModuleDatabase, sources: SnapshotSources): WorkerQueue {
  return reportsWorkerQueue(db, snapshotCalculators(sources), undefined, undefined, (householdId, date) =>
    sources.dayEnd(householdId, date),
  );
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

/**
 * `db` is the reports module's own database (`ModuleDatabases.for("reports")`); `today` — «today» of the space. A value
 * computed for an earlier day is not served as today's: it reads as not available and stale until recomputed.
 */
export function createSnapshotReader(
  db: ModuleDatabase,
  today: (householdId: string) => Promise<string>,
): SnapshotReader {
  return {
    async read(householdId, kind) {
      // Read before the transaction: household's database is another module's.
      const date = await today(householdId);
      const read = await db.inHousehold(householdId, (q) =>
        readSnapshot(databaseSnapshotStore(q), { householdId, kind }),
      );
      const computedFor = valueDate(read.value);
      if (computedFor === undefined || computedFor === date) return read;
      return { ...read, available: false, stale: true, value: null };
    },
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
