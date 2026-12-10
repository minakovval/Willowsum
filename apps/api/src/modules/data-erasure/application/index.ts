// Application layer of data-erasure: use cases, transactions, permission checks (ARC-01 FR 5).
// Uses ports; adapters are wired in ../index.ts.
export {
  clearDataStatus,
  eraseSpaceData,
  ErasureError,
  erasureStatus,
  pendingClearSpaces,
  retryClearData,
  reapplyErasures,
  requestClearData,
  requestErasure,
  runClearData,
  runErasure,
} from "./erasure.ts";
export type { ClearDataState, ErasureDeps, SpaceStepReason } from "./erasure.ts";
