// Public interface of the saved-views module (ARC-01 FR 2). Other modules import only this file.
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import { eraseHouseholdSavedViews, savedViewsRoutes } from "./adapters/index.ts";

/**
 * Saved views of the lists (DAT-01@accounts FR 7) and the user's own columns of a list (FR 9): routes /v1/saved-views and
 * /v1/list-columns/{list}, behind the release flag `data.saved_views`.
 */
export const savedViewsModule = defineModule({
  name: "saved-views",
  publishes: [],
  consumes: [],
  routes: savedViewsRoutes,
});

export { createSavedViewsServices, type SavedViewsServices } from "./adapters/index.ts";
export { LIST_KEYS, VIEW_MODES } from "./domain/index.ts";
export type { ListKey, ViewMode, ViewState } from "./domain/index.ts";

/** Erasure of a space's views and columns (NFR-12@PoC FR 3; ADR-0013): the owner's erasure script only. */
export interface SavedViewsErasure {
  /** Deletes every user's views and columns of the space. Repeating it deletes nothing. */
  eraseHousehold(
    householdId: string,
  ): Promise<{ readonly views: number; readonly columns: number; readonly idempotencyKeys: number }>;
}

/** `db` is the saved-views module's own database (`ModuleDatabases.for("saved-views")`). */
export function createSavedViewsErasure(db: ModuleDatabase): SavedViewsErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdSavedViews(db, householdId) };
}
