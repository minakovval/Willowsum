// The parse worker of file-parsers (IMP-06@PoC FR 8, ARC-06@PoC FR 4; #607 item 3): reads one statement file and
// analyses its table in its own thread with its own heap and time limits — the only place where the file's bytes are
// read into rows and where a recipe's patterns would run. It answers once: the parse, or the code of the refusal. It
// never logs.
import { parentPort, workerData } from "node:worker_threads";
import { answerFromWorker } from "../../../../platform/process/isolated.ts";
import {
  FileTooLargeError,
  NotASheetError,
  UnknownSheetError,
  originalPage,
  parseHistory,
  parseStatement,
  tableWindow,
  type ReadOptions,
  type TableWindowRequest,
} from "../../application/index.ts";
import { TableLimitError, type HistoryReadOptions, type StatementOptions } from "../../domain/index.ts";
import { AccountBindingError, openAccountBinding } from "./open-binding.ts";
import type { SealedAccountBinding } from "./run.ts";

/**
 * Characters of the parse as JSON: the reading and the analysis 2 MiB, the whole answer with the events 256 MiB (a 100 MiB file of
 * ordinary rows fits); a larger answer is refused as CORRUPTED.
 */
const ANALYSIS_CHARS = 2 * 1024 * 1024;
const RESULT_CHARS = 256 * 1024 * 1024;
/** A history file's answer keeps its bound (BUD-21: 25 MiB, 20 000 rows, stored sealed up to 32 MiB). */
const HISTORY_RESULT_CHARS = 16 * 1024 * 1024;

const { bytes, options, statement, binding, history, original, table, resultChars } = workerData as {
  bytes: Uint8Array;
  options: ReadOptions;
  statement: StatementOptions;
  binding?: SealedAccountBinding;
  /** A smaller bound of the statement's answer than `RESULT_CHARS` (tests). */
  resultChars?: number;
  /** BUD-21 FR 3, FR 4: a history file's parse with the user's corrections (no binding, no statement options). */
  history?: HistoryReadOptions;
  /** IMP-08 FR 4: a page of the original's grid (the cells as text, bounded). */
  original?: { page: number };
  /** IMP-09 FR 2: a window of the raw table of a workbook. */
  table?: TableWindowRequest;
};

await answerFromWorker(
  (message) => parentPort!.postMessage(message),
  () => {
    if (table) return tableWindow(bytes, table);
    if (original) return originalPage(bytes, options, original.page);
    if (history) {
      const parsed = parseHistory(bytes, options, history);
      if (JSON.stringify(parsed).length > HISTORY_RESULT_CHARS) throw new Error("result too large");
      return parsed;
    }
    const parse = parseStatement(bytes, options, statement, openAccountBinding(binding));
    // The answer is copied into the API process: it stays bounded whatever the file holds.
    if (JSON.stringify({ reading: parse.reading, analysis: parse.analysis }).length > ANALYSIS_CHARS)
      throw new Error("result too large");
    if (JSON.stringify(parse).length > Math.min(RESULT_CHARS, resultChars ?? RESULT_CHARS))
      throw new Error("result too large");
    return parse;
  },
  (error) =>
    error instanceof NotASheetError
      ? "NOT_A_SHEET"
      : error instanceof UnknownSheetError
        ? "UNKNOWN_SHEET"
        : error instanceof AccountBindingError
          ? "ACCOUNT_BINDING"
          : error instanceof FileTooLargeError
            ? "FILE_TOO_LARGE"
            : error instanceof TableLimitError
              ? `TABLE_LIMIT:${error.ceiling}`
              : "CORRUPTED",
);
