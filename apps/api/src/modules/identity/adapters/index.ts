// Adapters of identity: database (ModuleDatabase, schema «identity»), HTTP, external services.
export { argon2Hasher, ARGON2_PARAMETERS, nodeSecrets } from "./crypto.ts";
export { databaseIdentityStore, databaseSlidingLimiter } from "./db/store.ts";
export { identityRoutes, SESSION_COOKIE } from "./http/routes.ts";
export {
  authenticateSession,
  createIdentityMaintenance,
  createIdentityServices,
  createSessionRevocation,
  identityDeps,
  spendSessionStepUp,
} from "./http/services.ts";
export type { IdentityServices, IdentityServicesOptions } from "./http/services.ts";
export { createIdentityErasure, firstSpaceOwnerOf } from "./db/erasure.ts";
export { liftAccountHold, placeAccountHold } from "./db/holds.ts";
export type { IdentityErasure } from "./db/erasure.ts";
export { createSmokeAccounts } from "./smoke-account.ts";
