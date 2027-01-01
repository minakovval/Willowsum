// Domain layer of import-sessions: pure rules, no I/O (ARC-01 FR 5). Allowed imports: this folder,
// @willowsum/domain-kernel, zod, decimal.js.
export {
  BATCH_LIMITS,
  BATCH_REJECTIONS,
  BATCH_STATES,
  BatchStateError,
  canMove,
  DRAFT_STATES,
  DRAFT_WARNING_DAYS,
  draftDeletionAt,
  draftWarns,
  isDraftState,
  isUnapplied,
  move,
  staleBefore,
  takesFiles,
  UNAPPLIED_RETENTION_DAYS,
} from "./batch.ts";
export type { BatchRejectionCode, BatchState } from "./batch.ts";
export {
  batchStateAfterParse,
  fileMayLeave,
  PARSE_FILES_PER_HOUR,
  PARSE_REFUSALS,
  PARSE_STATES,
  stateAfterFileLeft,
  takesNamedParse,
  takesParse,
} from "./parse.ts";
export type { ParseRefusalCode, ParseState } from "./parse.ts";
export { accountColumns, maskCells, maskLabelled, maskNumbers, maskText, type MaskColumn } from "./mask.ts";
export { ACCOUNT_MATCHES, accountFor, reissuedFor, REISSUED_MAX } from "./account-match.ts";
export {
  BALANCE_GAP_DAYS,
  combineProposals,
  EVIDENCE_ACCOUNTS_MAX,
  openingContinues,
  OPERATIONS_MIN,
  OPERATIONS_SAMPLE,
  operationsEvidence,
  PROPOSAL_KINDS,
  proposeAccount,
  type AccountEvidence,
  type OperationsHeld,
  type Proposal,
  type ProposalKind,
  type ProposalOutcome,
  type ProposalReason,
} from "./account-proposal.ts";
export type { AccountCandidate, AccountMatchKind, AccountPick } from "./account-match.ts";
export {
  accountValues,
  classifyRows,
  HISTORY_SKIPS,
  HISTORY_STALL_MS,
  HISTORY_TAG_MAX,
  HISTORY_VIEW_LIMITS,
  labelCounts,
  labelTree,
  progressStalled,
  rowCategories,
  splitTags,
  withTransferLabel,
} from "./history.ts";
export type {
  HistoryRowFields,
  HistorySkip,
  HistorySummary,
  LabelAction,
  LabelNode,
  ReadRow,
  ResolvedLabelAnswer,
} from "./history.ts";
export { matchRows, rowIdentity } from "./reparse.ts";
export type { IdentityRow, RowMatch } from "./reparse.ts";
export {
  csvCell,
  ERROR_FILE_HEADER,
  ERROR_FILE_LOCALES,
  ERROR_FILE_ROWS_MAX,
  ERROR_REASONS,
  errorFileCsv,
  ErrorFileTooLarge,
} from "./error-file.ts";
export type { ErrorFileLocale, ErrorReason, ErrorRow } from "./error-file.ts";
export { readCorrectedErrorFile } from "./error-file-profile.ts";
export type { CorrectedErrorFile } from "./error-file-profile.ts";
export { ibanVerdict, tailOfName } from "./iban-tail.ts";
export type { AccountIbanTails, IbanVerdict } from "./iban-tail.ts";
