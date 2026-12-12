// Application layer of file-parsers: use cases, transactions, permission checks (ARC-01 FR 5).
// Uses ports; adapters are wired in ../index.ts.
export { FileTooLargeError, fingerprintOf, readDelimitedFile, READ_LIMITS } from "./read-file.ts";
export type { FileReading, ReadOptions } from "./read-file.ts";
export { parseStatement } from "./parse-statement.ts";
export type { OpenedAccountBinding, StatementParse } from "./parse-statement.ts";
export { parseHistory } from "./parse-history.ts";
export type { HistoryParse, HistorySourceChoice } from "./parse-history.ts";
export { cellText, ORIGINAL_LIMITS, originalPage } from "./original-rows.ts";
export {
  NotASheetError,
  TABLE_WINDOW_LIMITS,
  UnknownSheetError,
  tableWindow,
  type TableWindow,
  type TableWindowRequest,
} from "./table-window.ts";
export type { OriginalPage, OriginalRow } from "./original-rows.ts";
export { workbookAccounts } from "./workbook-accounts.ts";
export type { WorkbookAccounts } from "./workbook-accounts.ts";
