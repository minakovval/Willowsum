import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";

/**
 * A query runner of a route: the caller's id rides along so that module code can keep a draft to its author. Jobs and
 * module-to-module calls have none and see every batch of the space.
 */
export interface ViewerQueryRunner extends HouseholdQueryRunner {
  readonly viewerId?: string;
  /** IMP-01@import FR 1: the caller sees sensitive documents, so restricted batches too. Absent — does not. */
  readonly seesRestricted?: boolean;
}

export function asViewer(
  q: HouseholdQueryRunner,
  viewerId: string,
  seesRestricted = false,
): ViewerQueryRunner {
  return {
    householdId: q.householdId,
    query: (text, values) => q.query(text, values),
    viewerId,
    seesRestricted,
  };
}

/** IMP-01@import FR 1, AC13: SQL that keeps restricted batches from a caller without the right; jobs have no viewer. */
export function visibleRestricted(q: ViewerQueryRunner, column = "restricted"): string {
  return q.viewerId !== undefined && q.seesRestricted !== true ? ` AND NOT ${column}` : "";
}
