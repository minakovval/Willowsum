// Domain layer of file-storage: pure rules, no I/O (ARC-01 FR 5). Allowed imports: this folder,
// @willowsum/domain-kernel, zod, decimal.js.
export {
  ARCHIVE_LIMITS,
  FILE_LIMITS,
  INSPECTION_LIMITS,
  PARSE_CEILINGS,
  SIGNED_LINK_MAX_TTL_MS,
} from "./limits.ts";
export { FileRejectedError, REJECTION_CODES, reject, rejection } from "./rejection.ts";
export type { Rejection, RejectionCode } from "./rejection.ts";
export { ATTACHMENT_CONTENT_TYPES, ATTACHMENT_FORMATS, attachmentFormat } from "./attachment.ts";
export type { AttachmentFormat } from "./attachment.ts";
