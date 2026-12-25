// What one reading of a file is kept with: the engine version, the facts and the list of checks (ENG-07 FR 6).
import type { Check } from "./checks.ts";
import type { ColumnFacts } from "./columns.ts";
import type { OperationFacts } from "./operations.ts";
import { FactsError } from "./rule.ts";

/** 1 to 16 characters; never a plain integer, which the old reader's versions are. Grows with the reading (FR 15). */
export const ENGINE_VERSION = "n1";

export interface FileFacts {
  readonly engineVersion: string;
  /** One per table, in file order. */
  readonly tables: readonly ColumnFacts[];
  readonly operations: OperationFacts;
  /** Every check, the impossible ones too, so nothing is left unsaid. */
  readonly checks: readonly Check[];
}

/** Refuses a reading without a table or without a check: the impossible checks are named too (ENG-07 FR 6). */
export function fileFacts(facts: Omit<FileFacts, "engineVersion">): FileFacts {
  if (facts.tables.length === 0 || facts.checks.length === 0) throw new FactsError("FILE_FACTS_INCOMPLETE");
  // The version goes last: no extra key of the input replaces it.
  return { ...facts, engineVersion: ENGINE_VERSION };
}
