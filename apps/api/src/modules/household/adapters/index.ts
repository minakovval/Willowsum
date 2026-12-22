// Adapters of household: database (ModuleDatabase, schema «household»), HTTP, external services.
export { databaseSpacesStore, spaceSettingsTx } from "./db/store.ts";
export {
  erasureGate,
  heldSpaceIds,
  markedForErasure,
  releaseErasureMarks,
  spaceHeld,
  spacesOfAccount,
  type ErasureGate,
  type ErasureGateInput,
} from "./db/erasure.ts";
export { insertHold, liftHold, listHolds, lockHoldSubject } from "./db/holds.ts";
export { createHouseholdServices, householdRoutes, type HouseholdServices } from "./http/index.ts";
