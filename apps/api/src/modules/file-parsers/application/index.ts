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
// ENG-08: the new engine's reading of a whole file; run only in the isolated parse worker.
export { readEngineFile } from "./engine/read-engine-file.ts";
export { statementOfEngine } from "./engine/to-statement.ts";
export {
  accountCurrencyHints,
  headerCurrencyColumn,
  headerCurrencyHints,
  purchaseCurrencyCounts,
} from "./engine/header-currencies.ts";
// The shape of a person's answers, checked where they arrive as where they are read.
export { ANSWER_CODES, ANSWER_LIST_MAX, shapedAnswers, TABLE_ANSWER_KEYS } from "./engine/answers.ts";
export { balanceTarget, withBalance } from "./engine/entered.ts";
export { REVIEW_ROWS_MAX } from "./engine/review-rule.ts";
export type { EngineStatement } from "./engine/to-statement.ts";
export type {
  EngineAccount,
  EngineAnswers,
  EngineBalance,
  EngineBlock,
  EngineGroup,
  EngineInput,
  EngineOpenField,
  EngineOperation,
  EnginePrevious,
  EngineReading,
  EngineRejected,
  EngineStatus,
  EngineTable,
  EngineTableAnswers,
  EngineVariant,
} from "./engine/types.ts";
