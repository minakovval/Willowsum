import { ANALYSIS_LIMITS, IN_VALUES, OUT_VALUES, type StatementAnalysis } from "./analysis.ts";
import type { StatementEvents } from "./events.ts";
import { normalizeHeaderCell } from "./format.ts";
import { isEmptyMark } from "./history-sources.ts";
import { ACCOUNT_HEADER_WORDS } from "./pairs.ts";

/**
 * IMP-05@PoC FR 5: what the words of a direction column say about the printed signs. Marks only: no amount is changed
 * here. Pure and deterministic.
 */
export interface WordSigns {
  /** Rows (from 1) whose word says what the printed sign says. */
  readonly agreeing: ReadonlySet<number>;
  /** Rows (from 1) whose word says the opposite of the printed sign. */
  readonly denied: ReadonlySet<number>;
}

const METHOD_WORDS: ReadonlySet<string> = new Set(["method", "спосіб", "метод"]);

/** «Card type», «Payment method»: its «Credit» and «Debit» name the card, not the direction of the row. */
const namesInstrument = (header: string | null): boolean =>
  header !== null &&
  normalizeHeaderCell(header)
    .split(" ")
    .some((w) => ACCOUNT_HEADER_WORDS.has(w) || METHOD_WORDS.has(w));

/**
 * A column of direction words for the marks: both an outflow and an inflow word, and such words in most filled cells —
 * a third word («Fee», «Reversal») or a synonym («DR» beside «Debit») does not silence the others. Wider than
 * `isDirectionColumn`, which decides amounts.
 */
function hasDirectionWords(cells: readonly string[]): boolean {
  // «-» and «+» are words; the other «no value» prints («N/A», «—») are empty cells.
  const filled = cells.filter((c) => c !== "" && (OUT_VALUES.has(c) || IN_VALUES.has(c) || !isEmptyMark(c)));
  const out = filled.filter((c) => OUT_VALUES.has(c)).length;
  const inflow = filled.filter((c) => IN_VALUES.has(c)).length;
  return out > 0 && inflow > 0 && (out + inflow) * 2 > filled.length;
}

/**
 * The first column of direction words beside the amount column, read row by row against the amounts as printed. A zero,
 * an empty cell and a word the engine does not know say nothing.
 */
export function wordSigns(
  rows: readonly (readonly string[])[],
  analysis: StatementAnalysis,
  events: StatementEvents,
): WordSigns {
  const agreeing = new Set<number>();
  const denied = new Set<number>();
  const amount = analysis.columns.find((c) => c.role.chosen.value === "amount")?.column;
  if (amount === undefined) return { agreeing, denied };
  for (const { column, header } of analysis.columns) {
    if (column === amount || namesInstrument(header)) continue;
    const cells = events.events.map((e) => (rows[e.row - 1]?.[column - 1] ?? "").trim().toLowerCase());
    if (!hasDirectionWords(cells.slice(0, ANALYSIS_LIMITS.sampleRows))) continue;
    events.events.forEach((e, i) => {
      const [out, inflow] = [OUT_VALUES.has(cells[i]!), IN_VALUES.has(cells[i]!)];
      const printed = e.legs[0]?.amount;
      if (printed === undefined || !/[1-9]/.test(printed) || !(out || inflow)) return;
      (out === printed.startsWith("-") ? agreeing : denied).add(e.row);
    });
    break;
  }
  return { agreeing, denied };
}
