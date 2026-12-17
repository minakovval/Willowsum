/**
 * Characters of the parse as JSON: the reading and the analysis 2 MiB, the whole answer with the events 256 MiB (a 100 MiB file of
 * ordinary rows fits); a larger answer is refused as CORRUPTED.
 */
export const ANALYSIS_CHARS = 2 * 1024 * 1024;
export const RESULT_CHARS = 256 * 1024 * 1024;
/** A history file's answer keeps its bound (BUD-21: 25 MiB, 20 000 rows, stored sealed up to 32 MiB). */
export const HISTORY_RESULT_CHARS = 16 * 1024 * 1024;

/** The bound of a statement's answer: `RESULT_CHARS`, or a smaller one a test sets (never a larger one). */
export function statementResultBound(override?: number): number {
  return Math.min(RESULT_CHARS, override ?? RESULT_CHARS);
}
