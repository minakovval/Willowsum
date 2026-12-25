// Public interface of the file-parsers module (ARC-01 FR 2). Other modules import only this file.
//
// Reading a file into rows (`readDelimitedFile`) and matching a recipe's patterns (`compilePattern(...).match`) are
// not exported: they run only in the isolated parse worker, behind `isolatedStatementParser` (#607 item 3). The API
// process may check a pattern (`checkPattern`) but never run it on a file's text.
import { defineModule } from "../../platform/modules/define.ts";

export const fileParsersModule = defineModule({
  name: "file-parsers",
  publishes: [],
  consumes: [],
});

export {
  isolatedStatementParser,
  PARSE_ENGINE_VERSION,
  PARSE_LIMITS,
  PARSE_PROFILE_SET_VERSION,
  StatementParseError,
} from "./adapters/index.ts";
export type {
  HistoryParser,
  OriginalReader,
  SealedAccountBinding,
  StatementParser,
  StatementParserOptions,
  StatementParseRefusal,
} from "./adapters/index.ts";
export {
  cellText,
  fingerprintOf,
  ORIGINAL_LIMITS,
  READ_LIMITS,
  TABLE_WINDOW_LIMITS,
} from "./application/index.ts";
export type {
  FileReading,
  HistoryParse,
  HistorySourceChoice,
  OriginalPage,
  OriginalRow,
  ReadOptions,
  StatementParse,
  TableWindow,
  TableWindowRequest,
} from "./application/index.ts";
export {
  ANALYSIS_LIMITS,
  checkPattern,
  compareSignatures,
  DATE_ORDERS,
  rowShowsEvent,
  DELIMITERS,
  ENCODINGS,
  PATTERN_LIMITS,
  ROLES,
  RULE_GROUPS,
  RULE_WARNINGS,
  signatureSimilarity,
  TABLE_LIMITS,
  TableLimitError,
} from "./domain/index.ts";
export {
  HISTORY_LIMITS,
  HISTORY_MISSING,
  HISTORY_ROLES,
  directedAmount,
  looksLikeHistory,
  OPERATION_KINDS,
  isTransferMark,
  operationKind,
  USER_ANALYSIS_ROLES,
} from "./domain/index.ts";
export type {
  ColumnRole,
  HistoryColumn,
  HistoryMissing,
  HistoryReadOptions,
  HistoryRole,
  HistoryRow,
  OperationKind,
  OperationTypes,
  AmountVariant,
  DateSourceVariant,
  TransferValue,
  UserAnalysisColumn,
  UserAnalysisRole,
} from "./domain/index.ts";
export {
  ACCOUNT_BINDINGS,
  ACCOUNT_SOURCES,
  accountDisplayName,
  wideSourceRow,
  bankName,
  CHECK_KINDS,
  EVENT_LIMITS,
  FLAG_SEVERITY,
  historyGap,
  INSTITUTION_LIMITS,
  readingFits,
  SIGN_BASES,
} from "./domain/index.ts";
export type {
  AccountEvidence,
  AmountClarification,
  AmountReading,
  BatchFlag,
  BatchFlagCode,
  CheckKind,
  CheckStatus,
  Clarification,
  ControlCheck,
  DateOrderClarification,
  DeclaredFigures,
  DetectedAccount,
  FileAccount,
  FileAccounts,
  HistoryGap,
  HistoryStatus,
  Institution,
  MismatchReason,
  RowSign,
  Severity,
  SignBasis,
  SignReview,
  StatementBounds,
  StatementChecks,
  FileCard,
} from "./domain/index.ts";
export { readingColumns, unreadRows } from "./domain/index.ts";
export type { ReadingColumn, UnreadRows } from "./domain/index.ts";
export type {
  AccountBindingKind,
  AccountMatch,
  CurrencyRecognition,
  EventFlag,
  EventFiller,
  EventLeg,
  StatementEvent,
  StatementEvents,
  StatementOptions,
  ColumnAnalysis,
  ParseRules,
  RecipeReport,
  RowNote,
  RuleGroup,
  RuleWarning,
  CurrencyAnalysis,
  DateFormat,
  DateOrder,
  Decision,
  DecisionFlag,
  Delimiter,
  Encoding,
  Evidence,
  EvidenceCode,
  Example,
  FormatMatch,
  FormatSignature,
  Hypothesis,
  NumberFormat,
  PatternCheck,
  PatternIssue,
  Quote,
  Role,
  SignMode,
  StatementAnalysis,
  TableAnalysis,
  TableCeiling,
} from "./domain/index.ts";
// IMP-08@main-flows FR 7: what a column's header says about the currency of the amounts — two short header matches, no
// file text is parsed.
export { headerCurrencies } from "./domain/debited.ts";
export {
  mayHoldUnreadAmount,
  namesAccountAmount,
  namesOperationCurrency,
  namesOperationSide,
} from "./domain/analysis.ts";
