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
  readEngineFile,
  tableWindow,
  type EngineInput,
  type ReadOptions,
  type TableWindowRequest,
} from "../../application/index.ts";
import { TableLimitError, type HistoryReadOptions, type StatementOptions } from "../../domain/index.ts";
import { ANALYSIS_CHARS, HISTORY_RESULT_CHARS, statementResultBound } from "./result-bounds.ts";
import { AccountBindingError, openAccountBinding } from "./open-binding.ts";
import { zlibUnzip } from "../excel/unzip.ts";
import type { SealedAccountBinding } from "./run.ts";

const { bytes, options, statement, binding, history, original, table, engine, both, resultChars } =
  workerData as {
    bytes: Uint8Array;
    options: ReadOptions;
    statement: StatementOptions;
    binding?: SealedAccountBinding;
    /** A smaller bound of the statement's answer than `RESULT_CHARS` (result-bounds.ts) (tests). */
    resultChars?: number;
    /** BUD-21 FR 3, FR 4: a history file's parse with the user's corrections (no binding, no statement options). */
    history?: HistoryReadOptions;
    /** IMP-08 FR 4: a page of the original's grid (the cells as text, bounded). */
    original?: { page: number };
    /** IMP-09 FR 2: a window of the raw table of a workbook. */
    table?: TableWindowRequest;
    /** ENG-08: the new engine's reading of the whole file, with the answers given so far. */
    engine?: { input: EngineInput; answers: unknown };
    /** ENG-08@engine FR 5: the old reading and then the new engine's in one turn; the country is the old reading's. */
    both?: { input: Omit<EngineInput, "country">; answers: unknown };
  };

/** The answer is copied into the API process: each reading stays bounded whatever the file holds. */
function engineReading(input: EngineInput, answers: unknown) {
  const reading = readEngineFile(bytes, input, answers, zlibUnzip);
  if (JSON.stringify(reading).length > statementResultBound(resultChars)) throw new Error("result too large");
  return reading;
}

function statementReading() {
  const parse = parseStatement(bytes, options, statement, openAccountBinding(binding));
  if (JSON.stringify({ reading: parse.reading, analysis: parse.analysis }).length > ANALYSIS_CHARS)
    throw new Error("result too large");
  if (JSON.stringify(parse).length > statementResultBound(resultChars)) throw new Error("result too large");
  return parse;
}

await answerFromWorker(
  (message) => parentPort!.postMessage(message),
  () => {
    if (engine) return engineReading(engine.input, engine.answers);
    if (table) return tableWindow(bytes, table);
    if (original) return originalPage(bytes, options, original.page);
    if (history) {
      const parsed = parseHistory(bytes, options, history);
      if (JSON.stringify(parsed).length > HISTORY_RESULT_CHARS) throw new Error("result too large");
      return parsed;
    }
    const parse = statementReading();
    if (!both) return parse;
    const country = parse.events.country?.code ?? null;
    return { old: parse, engine: engineReading({ ...both.input, country }, both.answers) };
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
