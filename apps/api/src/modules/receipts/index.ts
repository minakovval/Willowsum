// Public interface of the receipts module (ARC-01 FR 2). Other modules import only this file.
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import { eraseHouseholdReceipts } from "./adapters/index.ts";

/** Receipts entered by hand and their matching with a transaction (BUD-15@import FR 3, FR 12; FLW-42@import FR 4). */
export const receiptsModule = defineModule({
  name: "receipts",
  publishes: [],
  consumes: [],
  routes: [],
});

/** Erasure of a space's receipts (NFR-12@PoC FR 3; ADR-0013): the owner's erasure script only. */
export interface ReceiptsErasure {
  eraseHousehold(householdId: string): Promise<{ readonly receipts: number }>;
}

/** `db` is the receipts module's own database (`ModuleDatabases.for("receipts")`). */
export function createReceiptsErasure(db: ModuleDatabase): ReceiptsErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdReceipts(db, householdId) };
}
