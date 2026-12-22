// Application layer of household: use cases, transactions, permission checks (ARC-01 FR 5).
// Uses ports; adapters are wired in ../index.ts.
export { createSpace, ensureFirstSpace } from "./spaces.ts";
export type {
  CreateSpaceResult,
  ListedSpace,
  NewSpace,
  SpaceAudit,
  SpaceMembership,
  SpacesDeps,
  SpacesStore,
  SpacesTx,
} from "./spaces.ts";
export {
  destroySpaceKey,
  fieldOpener,
  newSpaceKey,
  openBytes,
  openField,
  openWithFieldOpener,
  rewrapFromSource,
  rewrapSpaceKeys,
  unopenableSpaceKeys,
  sealBytes,
  sealField,
  SEAL_BYTES_MAX,
  SEAL_MAX_LENGTH,
  wipeFieldOpener,
} from "./space-keys.ts";
export type {
  FieldOpener,
  RewrapFromResult,
  RewrapResult,
  RewrapSource,
  SpaceKeyAudit,
  SpaceKeysDeps,
} from "./space-keys.ts";
export { abortDataKeyRotations, rotateDataKeys, RotationTargetError } from "./data-key-rotation.ts";
export type {
  DataKeyAbortResult,
  DataKeyRotationOptions,
  DataKeyRotationResult,
} from "./data-key-rotation.ts";
export { changeSpaceIdleTimeout, changeSpaceTimeZone, renameSpace } from "./settings.ts";
export type { RenameResult, SpaceRenameAudit, SpaceSettings, SpaceSettingsTx } from "./settings.ts";
export { draftPurpose, openDraft, saveDraft, sealDraft } from "./form-drafts.ts";
export type { DraftAuthor, DraftSeal, DraftsTx, DraftStamp } from "./form-drafts.ts";
