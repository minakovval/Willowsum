import {
  looksLikeHistory,
  type FileCard,
  type StatementEvent,
  type UserAnalysisColumn,
} from "../domain/index.ts";

/**
 * FLW-10@main-flows AC1, IMP-08@main-flows FR 4, AC27 (main-flows PR 7): the facts of a file's card that the checks
 * do not hold — the encoding and delimiter the parse chose, the period of the rows, the share of the table's rows that
 * became events, the kind of data and whether the card asks «категорії банку чи ваш розбір» (a bank statement with a
 * column of categories). Runs in the parse worker; counts, codes and dates only, never a value of the file.
 */
export function fileCard(input: {
  readonly workbook: boolean;
  readonly encoding: string;
  readonly delimiter: string;
  readonly events: readonly Pick<StatementEvent, "date" | "legs">[];
  readonly dataRows: number;
  readonly userColumns: readonly UserAnalysisColumn[];
  /** The file holds several accounts (an account column, blocks, the wide format): the user's own table. */
  readonly multiAccount: boolean;
  /** The file names its bank (`detected.bank`): a bank statement. */
  readonly bank: boolean;
}): FileCard {
  const dates = input.events.flatMap((e) => (e.date === null ? [] : [e.date])).sort();
  // A row is parsed when it has a date and an amount; a flagged row the engine could not read does not count.
  const parsed = input.events.filter((e) => e.date !== null && e.legs.length > 0).length;
  const category = input.userColumns.some((c) => c.role === "category");
  // A statement of a bank — also with a column of categories — stays a statement; a file that names no bank and has
  // user's categories or several accounts is the user's own table.
  const table = input.multiAccount || (!input.bank && looksLikeHistory(input.userColumns));
  return {
    kind: table ? "table" : "statement",
    encoding: input.workbook ? null : input.encoding,
    delimiter: input.workbook ? null : input.delimiter,
    period: dates.length === 0 ? null : { from: dates[0]!, to: dates[dates.length - 1]! },
    rows: { parsed, inTable: Math.max(input.dataRows, input.events.length) },
    categoryQuestion: input.bank && !input.multiAccount && category,
  };
}
