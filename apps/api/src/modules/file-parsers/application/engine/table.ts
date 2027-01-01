// One table of the file: what the search reads of it, and whether its account holds money or a debt (ENG-05 FR 7),
// which is asked before any direction question.
import { DomainError } from "@willowsum/domain-kernel";

import {
  answerOwed,
  decideOwed,
  namesDebt,
  newWork,
  printedSignFirst,
  readOnce,
  showReadings,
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
  readonly input: Omit<SearchInput, "balanceMeans" | "answers" | "signCloses">;
  readonly table: FoundTable;
  /** What the account the person imports into holds. */
  readonly holds: "money" | "debt" | null;
  /** The texts of the file beside the table that are no operation, for money or debt. */
  readonly texts: readonly string[];
  /** A minus may be taken for an expense without a question (ENG-03 FR 5); false where something asks. */
  readonly signsClose?: boolean;
  readonly oldYear: number | undefined;
}

export interface TableRead {
  readonly first: number;
  readonly shown: Shown;
  readonly result: SearchResult | null;
  readonly owed: Owed | null;
  readonly kept: EngineTableAnswers;
}

/** «#12»: the state value, or the value of the column of types, that record 12 shows. */
export const BY_RECORD = /^#\d+$/;

/** The bound of the whole file's work, shared by every reading of every table; the rest of `Work` is per reading. */
function within<T>(file: Work, reading: Work, run: () => T): T {
  Object.assign(reading, { rows: file.rows, walked: file.walked, cut: file.cut });
  const value = run();
  Object.assign(file, { rows: reading.rows, walked: reading.walked, cut: reading.cut });
  return value;
}

/**
 * The work of another reading of the same table. What hangs on no answer about money or debt is taken over; `judged` is
 * not, for its reads hold that meaning and its key does not.
 */
function nextWork(last: Work | null): Work {
  const next = newWork();
  return last ? { ...next, tables: last.tables, dated: last.dated, figures: last.figures } : next;
}

export function readTable(
  file: TableFile,
  answers: EngineTableAnswers,
  work: Work,
  rejected: EngineRejected[],
): TableRead {
  const first = file.table.firstRecord;
  // Only an account the person chose holds money here: with no type known the question stays.
  const signCloses = !!file.signsClose && file.holds === "money" && !namesDebt(file.texts);
  const run = (own: EngineTableAnswers) => {
    let refusedMoney: string | null = null;
    let last: Work | null = null;
    // The variants of a reading are run only for the one that is shown: see below.
    const search = (balanceMeans: "money" | "debt" | null, answered = own) => {
      const reading = (last = nextWork(last));
      const input = {
        ...file.input,
        balanceMeans,
        answers: searchAnswers(first, answered, file.oldYear),
        ...(signCloses && answered.moneyOrDebt !== "debt" && { signCloses }),
      };
      return { reading, read: within(work, reading, () => readOnce(input, reading)) };
    };
    const used = own.moneyOrDebt ?? (file.holds === "money" ? "money" : null);
    // A state value or a type that was not offered whole is named by the record that shows it.
    let answered = own;
    const byRecord = (name: string) => BY_RECORD.test(name);
    if (
      own.states?.some(({ value }) => byRecord(value)) ||
      own.direction?.some((one) => one.field === "type" && byRecord(one.type))
    ) {
      const bare = (given: EngineTableAnswers) => {
        const { read } = search(used, { ...given, direction: [] });
        return read.kind === "refused" ? null : read.result;
      };
      const result = bare({ ...own, states: [] });
      const states = new Map<string, string>(
        result?.open.flatMap((field) =>
          field.field === "state" ? [[`#${field.record}`, field.value] as const] : [],
        ),
      );
      answered = {
        ...own,
        ...(own.states && {
          states: own.states.map((one) => ({ ...one, value: states.get(one.value) ?? one.value })),
        }),
      };
      // The record that shows a type hangs on the states: a void row shows none. So the types are named under them.
      const typed = bare(answered);
      const types = new Map<string, string>(
        typed?.direction?.types.map(({ value, example }) => [`#${typed.directionRecords[example]}`, value]),
      );
      // A name no record has is never read as a word of the file: another type may be written so.
      const typeOf = (name: string) => types.get(name) ?? (byRecord(name) ? `${name}\u0000` : name);
      if (own.direction)
        answered = {
          ...answered,
          direction: own.direction.map((one) =>
            one.field === "type" ? { ...one, type: typeOf(one.type) } : one,
          ),
        };
    }
    let found = search(used, answered);
    let owed: Owed | null = null;
    const rows = found.read.kind === "refused" ? null : found.read.result.rowsRead;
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
          if (!(error instanceof DomainError)) throw error;
          refusedMoney = codeOf(error);
        }
      }
      const means = owed.balanceMeans?.value ?? null;
      if (means !== used) found = search(means, answered);
    }
    const { reading, read } = found;
    const seen = within(work, reading, () => showReadings(read, undefined, reading));
    // Only an account known to hold money: a debt or an unknown kind keeps the order of the search.
    const money = file.holds === "money" && (owed ? owed.balanceMeans?.value : used) === "money";
    return { shown: money ? printedSignFirst(seen) : seen, owed, refusedMoney };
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
