import type { StatementAnalysis } from "./analysis.ts";
import type { StatementEvent } from "./events.ts";

/**
 * IMP-08@main-flows FR 3, IMP-06@main-flows FR 1, IMP-09@main-flows FR 2: what the editor of the parsing rules shows next
 * to the rows — how the engine (and the recipe on top of it) read each column, and why the rows that were not read were
 * not. Pure; a column's header is cut and masked by the caller, no cell value of a row is returned.
 */
export interface ReadingColumn {
  /** 1-based, as in the file. */
  readonly column: number;
  readonly header: string | null;
  /** The role the reading gives the column (the recipe's choice, else the engine's). */
  readonly role: string;
  /** The day, the month or the year of a date printed in three columns; null — not a part of a date. */
  readonly part: "day" | "month" | "year" | null;
}

export type UnreadReason = "no-date" | "no-amount" | "date-unrecognised";

export interface UnreadRows {
  /** Rows of the table that are not read: no date or no amount (the card's share: `inTable` less `parsed`). */
  readonly count: number;
  /** The first few, each with its reason. */
  readonly examples: readonly { readonly row: number; readonly reason: UnreadReason }[];
}

export const UNREAD_EXAMPLES = 5;

const PARTS = new Set(["day", "month", "year"]);

export function readingColumns(
  analysis: StatementAnalysis,
  shown: (header: string | null) => string | null,
  /** The columns whose cells are read into the person's own fields (`StatementParse.userCells`): they are not ignored. */
  read: readonly { readonly column: number; readonly role: string }[] = [],
): ReadingColumn[] {
  return analysis.columns
    .filter((c) => c.column > 0)
    .map((c) => {
      const word = c.role.evidence.find((e) => e.code === "date-part")?.word;
      return {
        column: c.column,
        header: shown(c.header),
        role: read.find((r) => r.column === c.column)?.role ?? c.role.chosen.value,
        part: word !== undefined && PARTS.has(word) ? (word as "day" | "month" | "year") : null,
      };
    });
}

/** The reason a row was not read: a missing amount, an empty date, or a date the engine does not recognise. */
const reasonOf = (e: StatementEvent): UnreadReason | null => {
  if (e.date === null) return e.flags.includes("date-empty") ? "no-date" : "date-unrecognised";
  return e.legs.length === 0 ? "no-amount" : null;
};

export function unreadRows(analysis: StatementAnalysis, events: readonly StatementEvent[]): UnreadRows {
  const parsed = events.filter((e) => e.date !== null && e.legs.length > 0).length;
  const examples = events
    .flatMap((e) => {
      const reason = reasonOf(e);
      return reason === null ? [] : [{ row: e.row, reason }];
    })
    .slice(0, UNREAD_EXAMPLES);
  return {
    count: Math.max(analysis.table.dataRows, events.length) - parsed,
    examples,
  };
}
