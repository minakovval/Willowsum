import {
  ANALYSIS_LIMITS,
  IN_VALUES,
  isDirectionColumn,
  OUT_VALUES,
  type StatementAnalysis,
} from "./analysis.ts";
import type { StatementEvents } from "./events.ts";
import { normalizeHeaderCell } from "./format.ts";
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
    if (!isDirectionColumn(cells.slice(0, ANALYSIS_LIMITS.sampleRows))) continue;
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
