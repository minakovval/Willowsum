// The new reading engine (release «engine»). Nothing outside calls it yet; the old reader stays as it is.
export type { CellReading, StateFact, TableLayout } from "./layout.ts";
export {
  buildLedger,
  MIN_UNDATED_RECORDS_FOR_DATE_ABOVE,
  NothingToImportError,
  RECORD_CLASSES,
  TableOrderError,
} from "./ledger.ts";
export type {
  LedgerRecord,
  OpenChoice,
  OpenState,
  PrintedBalance,
  RecordClass,
  RecordLedger,
  RecordMark,
  RecordReason,
} from "./ledger.ts";
export { OPERATION_OUTCOMES, OutcomeError, settleOutcomes } from "./outcomes.ts";
export type { LedgerResults, OperationOutcome, RecordOutcome } from "./outcomes.ts";
export { stripInvisible } from "./text/clean.ts";
export { MAX_TEXT_BYTES, readText, tableRefusal, withoutEndMark } from "./text/read-text.ts";
export { hasOverlongRun } from "./text/long-cells.ts";
export { narrowed, widened } from "./text/width.ts";
export type { FileText, TextBasis, TextReading, TextRefusal } from "./text/read-text.ts";
export type { TextEncoding } from "./text/tables.ts";
export { splitTable, TABLE_DELIMITERS, type SplitCandidate, type TableSplit } from "./table/split.ts";
export { chooseReading, readingOf } from "./table/choose.ts";
export type { Reading, ReadingChoice, ReadingOperation } from "./table/choose.ts";
export { findSheetTables, findTables, layoutOf } from "./table/find.ts";
export { summaryRows } from "./table/summary.ts";
export type { FoundTable, SheetTables, TableDoubt, TableRoles } from "./table/find.ts";
export type { SplitRecord } from "./table/records.ts";
export { isNoValue, looksUnsplit, NO_VALUE_MARKS } from "./table/values.ts";
export { checkBalanceChain, CHECK_KINDS, compareFigures, isPassed } from "./facts/checks.ts";
export type {
  BalancePlace,
  Check,
  CheckKind,
  CheckReference,
  CheckState,
  FigureComparison,
  Reference,
  Unavailable,
} from "./facts/checks.ts";
export { COLUMN_ROLES, columnFacts } from "./facts/columns.ts";
export type { ColumnFacts, ColumnRole } from "./facts/columns.ts";
export { ENGINE_VERSION, fileFacts, type FileFacts } from "./facts/file.ts";
export { MAX_DISTINCT_RULES, OPERATION_FIELDS, operationFactsBuilder, ruleAt } from "./facts/operations.ts";
export type { OperationFacts, OperationFactsBuilder, OperationField } from "./facts/operations.ts";
export { BECAUSE, FactsError, makeRule, RULE_FIELDS } from "./facts/rule.ts";
export type { Basis, Because, Rejected, Rule, RuleField, RuleInput } from "./facts/rule.ts";
export { DECIMAL_MARKS, parseNumber, valueOf } from "./numbers/parse.ts";
export type { DecimalMark, ParsedNumber, TextAllowed } from "./numbers/parse.ts";
export {
  answerNumberQuestion,
  decideNumberColumn,
  numberQuestion,
  numberReader,
  readNumberCell,
} from "./numbers/column.ts";
export type {
  AmbiguousCell,
  ColumnInput,
  MarkedReading,
  NumberColumn,
  NumberFormat,
  NumberMark,
  NumberQuestion,
  NumberValue,
  PrintedTotal,
  Witness,
} from "./numbers/column.ts";
export { compareWithRounding, type Equality, type Rounding } from "./numbers/compare.ts";
export { fileKind, type FileKind } from "./excel/kind.ts";
export type { Unzip } from "./excel/package.ts";
export type { BookRefusal, Refused } from "./excel/refusal.ts";
export type { CellStyle, Shows } from "./excel/styles.ts";
export { CELL_KINDS, type CellKind } from "./excel/values.ts";
export { readWorkbook } from "./excel/workbook.ts";
export type { Book, BookSheet, OtherSheet, Visibility } from "./excel/workbook.ts";
export type { UnvaluedCell } from "./ledger.ts";
export { accountCell, type AccountCell } from "./excel/account.ts";
export { typedDates } from "./excel/dates.ts";
export type {
  DateCell,
  DateEvidence,
  DateOption,
  SheetCell,
  TwoReadings,
  TypedDates,
} from "./excel/dates.ts";
export { notStatement, type NotStatement } from "./excel/not-statement.ts";
export { placesOf, type Place, type Places } from "./excel/places.ts";
export { repeatedSheets } from "./excel/repeated.ts";
export type { OperationSheet, OperationTable, RepeatedSheet } from "./excel/repeated.ts";
export { shownBook } from "./excel/shown.ts";
export type { FormatSigns } from "./excel/shown.ts";
export { signedAmount, signedColumn } from "./excel/signs.ts";
export type { NumberCell, SignedColumn } from "./excel/signs.ts";
export { answerDirection, decideDirection, DirectionError, MAX_TYPE_VALUES } from "./direction/decide.ts";
export type {
  BalanceMeaning,
  Direction,
  DirectionAnswer,
  DirectionCell,
  DirectionChoice,
  DirectionInput,
  DirectionKind,
  DirectionMark,
  DirectionRow,
  FileDirectionMark,
  RowDirection,
  TypeField,
} from "./direction/decide.ts";
export { chainDoubts, rowOrder } from "./direction/chain.ts";
export type { ChainDoubt, ChainEvidence, DateColumn, RowOrder } from "./direction/chain.ts";
export { allowsDirectionMark, sideOfHeader, sideOfWord, type Side } from "./direction/words.ts";
export {
  answerDateOrder,
  answerPrimaryDate,
  answerYear,
  dateQuestion,
  dateReader,
  dateReadings,
  DatesError,
  decideDates,
  mainDates,
  operationDates,
  readDateCell,
  yearOffers,
  yearQuestion,
} from "./dates/column.ts";
export type {
  DateCalendar,
  DateChoice,
  DateColumnFacts,
  DateDecision,
  DateExample,
  DateMark,
  OperationDateMark,
  DateQuestion,
  DateRole,
  DatesInput,
  MainDates,
  MarkedDate,
  OperationDate,
  YearQuestion,
} from "./dates/column.ts";
export { printedPeriod } from "./dates/period.ts";
export { DATE_ORDERS, parseDate, type DateOrder, type ParsedDate } from "./dates/parse.ts";
export { epochDay, exists, isoDate } from "./dates/calendar.ts";
export { headerKind, mentionOf, minorDigits } from "./currency/mention.ts";
export type { HeaderKind, Mention, MentionPlace } from "./currency/mention.ts";
export {
  amountQuestions,
  AmountsError,
  answerAmounts,
  decideAmounts,
  MAX_AMOUNT_COLUMNS,
} from "./currency/decide.ts";
export type {
  AmountColumn,
  AmountMark,
  AmountQuestion,
  AmountRow,
  AmountsAnswer,
  AmountsInput,
  AmountsReading,
  Contradiction,
  CurrencyFileMark,
  TextColumn,
} from "./currency/decide.ts";
export { answerOwed, decideOwed, namesDebt, OwedError } from "./owed/decide.ts";
export type { Owed, OwedExample, OwedField, OwedInput, OwedQuestion, OwedSign } from "./owed/decide.ts";
export { accountQuestions, AccountsError, answerAccounts, decideAccounts, SKIP } from "./accounts/decide.ts";
export type {
  AccountBlock,
  AccountsAnswers,
  AccountsErrorCode,
  AccountsInput,
  AccountsQuestion,
  AccountsReading,
  AccountsTable,
  BlockMark,
  FileMark,
  SkippedSheet,
  Split,
} from "./accounts/decide.ts";
export { columnLine } from "./accounts/parts.ts";
export { columnsBesideSum, columnsPerAccount, rowsOfTwoSums } from "./accounts/signs.ts";
export { searchTable, SearchError } from "./search/search.ts";
export type {
  ByRowCurrency,
  CurrencyChoice,
  DebitedAnswer,
  MoneyResult,
  Purchase,
  RateRow,
} from "./search/money.ts";
export type {
  OpenField,
  SearchInput,
  SearchOperation,
  SearchReading,
  SearchResult,
  TableAnswers,
} from "./search/search.ts";
export type { AmountColumns, Broken, RoleSet } from "./search/enumerate.ts";
export { printedSignFirst } from "./search/printed-sign.ts";
export type { StateMeaning } from "./search/state.ts";
export type { ReportReason, ReportRow } from "./search/report.ts";
export {
  MAX_FIELD_VARIANTS,
  MAX_TRIED_ANSWERS,
  readingsToShow,
  readOnce,
  showReadings,
} from "./search/variants.ts";
export type { FieldShown, Shown, Variant, VariantRead } from "./search/variants.ts";
export type { RefusalReason } from "./search/refusal.ts";
export { decideStatus } from "./status/decide.ts";
export type {
  FileStatus,
  GroupStatus,
  MismatchQuestion,
  PreviousStatement,
  PrintedFigure,
  PrintedFigures,
  StatusGroup,
  StatusInput,
  StatusOperation,
  StatusReason,
  VerificationStatus,
} from "./status/decide.ts";
export { newWork, type Work } from "./search/search.ts";
export { decodeSingleByte } from "./text/tables.ts";
export type { SingleByteEncoding } from "./text/tables.ts";
export { statusOf } from "./status/reading.ts";
export { fileStatusOf } from "./status/decide.ts";
export type { BreakRow, Breaks } from "./status/breaks.ts";
export { figureLines, type FigureLine } from "./status/figures.ts";
export { confirmedLines, onlyInforms } from "./status/header-lines.ts";
export { mentionsBalance, wordingOf } from "./table/totals.ts";
export { shownText } from "./accounts/identity.ts";
export { collectEvidence, figuresDepend } from "./text/evidence.ts";
export { SINGLE_BYTE_ENCODINGS } from "./text/tables.ts";
export { STATE_MEANINGS } from "./search/state.ts";
export { TEXT_ENCODINGS } from "./text/tables.ts";
