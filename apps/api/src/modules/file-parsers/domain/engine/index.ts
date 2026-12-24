// The new reading engine (release «engine»). Nothing outside calls it yet; the old reader stays as it is.
export type { CellReading, StateFact, TableLayout } from "./layout.ts";
export {
  buildLedger,
  MIN_UNDATED_RECORDS_FOR_DATE_ABOVE,
  NothingToImportError,
  RECORD_CLASSES,
} from "./ledger.ts";
export type {
  LedgerRecord,
  OpenState,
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
export { GAP_TOLERANCE, MIN_COLUMN_GAP } from "./table/columns.ts";
export type { RecordMarkOfSplit, SplitRecord } from "./table/records.ts";
export {
  MAX_INSIDE_VALUE,
  MIN_SAME_WIDTH,
  MIN_SPLIT_RECORDS,
  MIN_TYPED_CELLS,
  splitTable,
  TABLE_DELIMITERS,
} from "./table/split.ts";
export type { Share, SplitCandidate, TableSplit } from "./table/split.ts";
