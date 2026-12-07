// Adapters of saved-views: database (ModuleDatabase, schema «saved_views»), HTTP, external services.
export { eraseHouseholdSavedViews } from "./db/erasure.ts";
export { createSavedViewsServices, savedViewsRoutes, type SavedViewsServices } from "./http/index.ts";
