// Domain layer of file-parsers: pure rules, no I/O (ARC-01 FR 5). Allowed imports: this folder,
// @willowsum/domain-kernel, zod, decimal.js.
export { checkPattern, compilePattern, PATTERN_LIMITS } from "./safe-pattern.ts";
export type { CompiledPattern, PatternCheck, PatternIssue, SafePattern } from "./safe-pattern.ts";
export { decodeText, detectEncoding, ENCODINGS, encodingSample } from "./encoding.ts";
export type { Encoding, EncodingGuess, EncodingResult } from "./encoding.ts";
export { DELIMITERS, detectDelimiter, readRows, TABLE_LIMITS, TableLimitError } from "./table.ts";
export type { Delimiter, DelimiterGuess, Quote, TableCeiling, TableReading } from "./table.ts";
export {
  compareSignatures,
  findHeaderRow,
  alignSecondHeaders,
  formatSignature,
  normalizeHeaderCell,
  preambleFigures,
  preambleRows,
  rowsAboveSecondHeader,
  repeatsHeader,
  signatureSimilarity,
  signatureText,
} from "./format.ts";
export type { FormatMatch, FormatSignature } from "./format.ts";
export { withLabelColumns } from "./column-labels.ts";
export { readingColumns, unreadRows, UNREAD_EXAMPLES } from "./reading-report.ts";
export type { ReadingColumn, UnreadReason, UnreadRows } from "./reading-report.ts";
export { analyzeTable, ANALYSIS_LIMITS, ROLES } from "./analysis.ts";
export type {
  ColumnAnalysis,
  CurrencyAnalysis,
  DateFormat,
  Decision,
  DecisionFlag,
  Evidence,
  EvidenceCode,
  Example,
  Hypothesis,
  NumberFormat,
  Role,
  SignMode,
  StatementAnalysis,
  TableAnalysis,
} from "./analysis.ts";
export {
  analyzeHistoryColumns,
  HISTORY_LIMITS,
  HISTORY_MISSING,
  HISTORY_ROLES,
  directedAmount,
  historyMissing,
  historyRows,
  ignoringColumns,
  isTransferMark,
  readsYesMarks,
  looksLikeHistory,
  OPERATION_KINDS,
  operationKind,
  operationTypes,
  shownColumns,
  statementView,
  transferValues,
  USER_ANALYSIS_ROLES,
  userAnalysisColumns,
  withColumnRoles,
} from "./history.ts";
export type {
  ColumnRole,
  HistoryColumn,
  HistoryMissing,
  HistoryReadOptions,
  HistoryRole,
  HistoryRow,
  OperationKind,
  OperationTypes,
  TransferValue,
  UserAnalysisColumn,
  UserAnalysisRole,
} from "./history.ts";
export {
  amountCandidates,
  blankEmptyMarks,
  withCutSums,
  dataRowIndexes,
  dateSources,
  inferDateOrder,
  isAmountHeader,
  isEmptyMark,
  partsDate,
  sourceDate,
} from "./history-sources.ts";
export type { AmountVariant, DateSourceVariant, SourceColumn } from "./history-sources.ts";
export { DATE_ORDERS } from "./values.ts";
export { rowShowsEvent } from "./row-match.ts";
export type { DateOrder, DecimalSeparator, ThousandsSeparator } from "./values.ts";
export { amountMark, headerCurrency, ISO_NUMERIC, recognizeCurrency } from "./currency.ts";
export type { CurrencyHints, CurrencyRecognition } from "./currency.ts";
export { EVENT_LIMITS, isReadRow, readEvents } from "./events.ts";
export type {
  EventFiller,
  EventFlag,
  EventLeg,
  StatementEvent,
  StatementEvents,
  StatementOptions,
} from "./events.ts";
export {
  ACCOUNT_BINDINGS,
  detectedMask,
  hasCardMask,
  maskedMismatch,
  maskLast4,
  matchAccount,
} from "./account.ts";
export {
  bankName,
  detectAccount,
  detectedBank,
  INSTITUTION_LIMITS,
  PRINTED_BANK_LIMITS,
  printedBank,
  isTradeJournal,
} from "./detect.ts";
export type { DetectedAccount, Institution } from "./detect.ts";
export { readFigures } from "./figures.ts";
export type { DeclaredFigures } from "./figures.ts";
export { CHECK_KINDS, checkControls, historyGap } from "./checks.ts";
export type {
  CheckKind,
  CheckStatus,
  ControlCheck,
  HistoryGap,
  HistoryStatus,
  StatementBounds,
} from "./checks.ts";
export { feesTaken, readFeeBasis, withFeeBasis } from "./fees.ts";
export type { FeeBasis, FeeReading } from "./fees.ts";
export { settleAmountDecimal } from "./amount-decimal.ts";
export { readCardDebt } from "./card-debt.ts";
export type { CardDebt, CardDebtReading } from "./card-debt.ts";
export { SIGN_BASES, SIGN_CONFIDENCE, balanceDoubt, reviewSigns } from "./signs.ts";
export type { RowSign, SignBasis, SignReview } from "./signs.ts";
export {
  clarifications,
  readingFits,
  unprovenChainRows,
  withoutDoubtfulThousands,
  withoutZeroTailFees,
} from "./clarify.ts";
export type { AmountClarification, AmountReading, Clarification, DateOrderClarification } from "./clarify.ts";
export { accountEvidence, FLAG_SEVERITY, isCreditCard, reviewStatement } from "./review.ts";
export { wordSigns, type WordSigns } from "./word-signs.ts";
export type {
  AccountEvidence,
  BatchFlag,
  BatchFlagCode,
  EngineChecks,
  EngineMismatch,
  MismatchReason,
  Severity,
  StatementChecks,
  FileCard,
} from "./review.ts";
export type { AccountBindingKind, AccountMatch } from "./account.ts";
export {
  applyExtract,
  alignToTable,
  applyRules,
  orderOfFormat,
  RULE_GROUPS,
  RULE_WARNINGS,
  ruleRows,
  signValuesOf,
  zeroAmountRows,
} from "./rules.ts";
export type {
  ParseRules,
  RecipeReport,
  RowNote,
  RuleGroup,
  RuleStatement,
  RuleWarning,
  RuleWarningCode,
} from "./rules.ts";
export {
  ACCOUNT_SOURCES,
  accountKey,
  accountLabel,
  detectBlocks,
  detectSheetAccounts,
  detectWide,
  findAccountColumn,
  inferHints,
  isPeriodName,
  MULTI_ACCOUNT_LIMITS,
  normalizeAmount,
  planFromSummaries,
  planSheets,
  summarizeSheet,
  splitByAccountColumn,
  wideEntries,
} from "./multi-account.ts";
export {
  accountDisplayName,
  readFileAccounts,
  wideRow,
  wideSourceRow,
  withReadRows,
  withRowCurrencies,
} from "./file-accounts.ts";
export type { FileAccount, FileAccounts, ReadFileAccounts, WideSource } from "./file-accounts.ts";
export type {
  AccountColumn,
  AccountSlice,
  AccountSource,
  ReadHints,
  SheetAccounts,
  SheetInput,
  SheetPlan,
  SheetSkipReason,
  WideEntry,
} from "./multi-account.ts";
