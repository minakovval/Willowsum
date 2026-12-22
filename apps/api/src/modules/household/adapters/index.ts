// Adapters of household: database (ModuleDatabase, schema «household»), HTTP, external services.
export { databaseSpacesStore, spaceSettingsTx } from "./db/store.ts";
export {
  erasureGate,
  markedForErasure,
  releaseErasureMarks,
  spacesOfAccount,
  type ErasureGate,
  type ErasureGateInput,
} from "./db/erasure.ts";
export { createHouseholdServices, householdRoutes, type HouseholdServices } from "./http/index.ts";
