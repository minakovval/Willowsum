// The result of every operation record (ENG-07 FR 7, AC 5). The caller decides the outcomes; here each operation gets
// exactly one of them, and what was not recognised waits for a person.
import { DomainError } from "@willowsum/domain-kernel";

import type { RecordLedger } from "./ledger.ts";

export const OPERATION_OUTCOMES = ["imported", "duplicate", "skipped", "error", "failed"] as const;
export type OperationOutcome = (typeof OPERATION_OUTCOMES)[number];

export interface RecordOutcome {
  readonly record: number;
  readonly outcome: OperationOutcome;
}

export class OutcomeError extends DomainError {
  readonly record: number;

  constructor(code: "OUTCOME_MISSING" | "OUTCOME_REPEATED" | "OUTCOME_NOT_AN_OPERATION", record: number) {
    super(code, "Each operation record has exactly one outcome");
    this.record = record;
  }
}

export interface LedgerResults {
  readonly counts: Readonly<Record<OperationOutcome, number>>;
  /** Unrecognised records: their result is «needs a person». */
  readonly needsPerson: readonly number[];
}

export function settleOutcomes(ledger: RecordLedger, outcomes: readonly RecordOutcome[]): LedgerResults {
  const given = new Map<number, OperationOutcome>();
  for (const { record, outcome } of outcomes) {
    if (ledger.records[record]?.class !== "operation") {
      throw new OutcomeError("OUTCOME_NOT_AN_OPERATION", record);
    }
    if (given.has(record)) throw new OutcomeError("OUTCOME_REPEATED", record);
    given.set(record, outcome);
  }
  const counts = Object.fromEntries(OPERATION_OUTCOMES.map((name) => [name, 0])) as Record<
    OperationOutcome,
    number
  >;
  const needsPerson: number[] = [];
  for (const { index, class: cls } of ledger.records) {
    if (cls === "unrecognised") needsPerson.push(index);
    if (cls !== "operation") continue;
    const outcome = given.get(index);
    if (outcome === undefined) throw new OutcomeError("OUTCOME_MISSING", index);
    counts[outcome] += 1;
  }
  return { counts, needsPerson };
}
