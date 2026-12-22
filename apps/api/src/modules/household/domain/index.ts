// Domain layer of household: pure rules, no I/O (ARC-01 FR 5). Allowed imports: this folder,
// @willowsum/domain-kernel, zod, decimal.js.
export {
  firstSpaceName,
  SPACE_NAME_MAX,
  SPACE_DEFAULT_TIME_ZONE,
  SPACE_NAME_PREFIX,
  SPACE_REPORTING_CURRENCY,
  SPACE_ROLES,
  SPACES_OWNED_MAX,
  spaceIdleMinutes,
  SPACE_IDLE_MINUTES_DEFAULT,
  SPACE_IDLE_MINUTES_MAX,
  SPACE_IDLE_MINUTES_MIN,
  spaceName,
  spaceTimeZone,
  spaceToday,
  nextDayStart,
  type SpaceRole,
} from "./spaces.ts";
export {
  DRAFT_FORMS,
  DRAFT_PAYLOAD_MAX_BYTES,
  DRAFT_PAYLOAD_MAX_DEPTH,
  DRAFT_TTL_MS,
  DRAFTS_MAX,
  draftPayloadJson,
  isDraftFormKey,
} from "./form-drafts.ts";
export {
  keyRef,
  SPACE_KEY_ERROR_CODES,
  SpaceKeyError,
  type SpaceKeyErrorCode,
  type StoredKeyRotation,
  type StoredSpaceKey,
} from "./keys.ts";
