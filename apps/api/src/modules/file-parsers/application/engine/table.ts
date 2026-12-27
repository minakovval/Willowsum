// One table of the file: what the search reads of it, and whether its account holds money or a debt (ENG-05 FR 7),
// which is asked before any direction question.
import {
  answerOwed,
  decideOwed,
  newWork,
  readingsToShow,
  type FoundTable,
  type Owed,
  type SearchInput,
  type SearchResult,
  type Shown,
  type Work,
} from "../../domain/engine/index.ts";
import { codeOf, fitting, searchAnswers } from "./answers.ts";
import type { EngineRejected, EngineTableAnswers } from "./types.ts";

export interface TableFile {
  /** Everything of the search's input that does not change with an answer. */
  readonly input: Omit<SearchInput, "balanceMeans" | "answers">;
  readonly table: FoundTable;
  /** What the account the person imports into holds. */
  readonly holds: "money" | "debt" | null;
  /** The texts of the file beside the table that are no operation, for money or debt. */
  readonly texts: readonly string[];
  readonly oldYear: number | undefined;
}

export interface TableRead {
  readonly first: number;
  readonly shown: Shown;
  readonly result: SearchResult | null;
  readonly owed: Owed | null;
  readonly kept: EngineTableAnswers;
}

/** The bound of the whole file's work, shared by every reading of every table; the rest of `Work` is per reading. */
function within<T>(shared: Work, run: (work: Work) => T): T {
  const work = { ...newWork(), rows: shared.rows, walked: shared.walked, cut: shared.cut };
  const value = run(work);
  Object.assign(shared, { rows: work.rows, walked: work.walked, cut: work.cut });
  return value;
}

export function readTable(
  file: TableFile,
  answers: EngineTableAnswers,
  work: Work,
  rejected: EngineRejected[],
): TableRead {
  const first = file.table.firstRecord;
  const run = (own: EngineTableAnswers) => {
    let refusedMoney: string | null = null;
    const search = (balanceMeans: "money" | "debt" | null) =>
      within(work, (bounded) =>
        readingsToShow(
          { ...file.input, balanceMeans, answers: searchAnswers(first, own, file.oldYear) },
          undefined,
          bounded,
        ),
      );
    const used = own.moneyOrDebt ?? (file.holds === "money" ? "money" : null);
    let shown = search(used);
    let owed: Owed | null = null;
    const rows = shown.kind === "refused" ? null : shown.result.rowsRead;
    if (rows) {
      owed = decideOwed({
        ...rows.input,
        chosen: file.holds,
        lines: file.texts,
        descriptions: rows.descriptions,
      });
      if (own.moneyOrDebt) {
        try {
          owed = answerOwed(owed, own.moneyOrDebt);
        } catch (error) {
          refusedMoney = codeOf(error);
        }
      }
      const means = owed.balanceMeans?.value ?? null;
      if (means !== used) shown = search(means);
    }
    return { shown, owed, refusedMoney };
  };
  const { value, kept } = fitting(first, answers, run, rejected);
  if (value.refusedMoney) rejected.push({ code: value.refusedMoney, table: first, field: "moneyOrDebt" });
  const { shown, owed } = value;
  const result = shown.kind === "refused" ? null : shown.result;
  if (result) notApplied(result, kept, rejected);
  return { first, shown, result, owed, kept };
}

/** Which open field each answer closes. */
const CLOSES: Partial<Record<keyof EngineTableAnswers, string>> = {
  number: "number",
  dateOrder: "date-order",
  year: "year",
  primaryDate: "primary-date",
  feeIncluded: "fee",
  currency: "currency",
};

/** An answer the search took and did not read is told too: it waits for another field, or fits nothing here. */
function notApplied(result: SearchResult, kept: EngineTableAnswers, rejected: EngineRejected[]): void {
  const open = new Set<string>(result.open.map(({ field }) => field));
  const waits = open.has("amount");
  for (const key of Object.keys(kept) as (keyof EngineTableAnswers)[]) {
    const late = waits && (key === "currency" || key === "debited" || key === "direction");
    if (late || open.has(CLOSES[key] ?? "")) {
      rejected.push({ code: "ANSWER_NOT_APPLIED", table: result.table, field: key });
    }
  }
}
