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
export { MAX_TEXT_BYTES, readText, tableRefusal } from "./text/read-text.ts";
export type { FileText, TextBasis, TextReading, TextRefusal } from "./text/read-text.ts";
export type { TextEncoding } from "./text/tables.ts";
export { splitTable, type SplitCandidate, type TableSplit } from "./table/split.ts";
export { chooseReading, readingOf } from "./table/choose.ts";
export type { Reading, ReadingChoice, ReadingOperation } from "./table/choose.ts";
export { findSheetTables, findTables, layoutOf } from "./table/find.ts";
export type { FoundTable, SheetTables, TableDoubt, TableRoles } from "./table/find.ts";
export type { SplitRecord } from "./table/records.ts";
export { NO_VALUE_MARKS } from "./table/values.ts";
