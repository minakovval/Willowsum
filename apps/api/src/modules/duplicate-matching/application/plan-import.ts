import {
  isSheetOnly,
  PlanTooLargeError,
  planBatch,
  planWindow,
  withDoubts,
  type IncomingRow,
  type KnownTransaction,
  type RowOutcome,
} from "../domain/index.ts";

/**
 * The plan of one file of an import batch (IMP-04@PoC FR 1–6; wave 2 row 43) for the apply step: reads the account's
 * transactions in the rows' window (dates ± 10 days) through the transactions module's public `ImportCandidates`, page
 * by page on its index, and runs the pure `planBatch`. Read only; nothing is written or marked. The apply step (the next
 * slice) calls it with the same file's earlier applied batch (import-sessions `sameFileApplied`, FR 3).
 */

/** One page of the account's transactions. */
export const PLAN_PAGE = 1_000;
/** The most transactions of the account one plan reads in its window; more — `PlanTooLargeError`, nothing planned. */
export const PLAN_EXISTING_MAX = 50_000;

export { PlanTooLargeError } from "../domain/index.ts";

export interface PlanDeps {
  /** The transactions module's public `ImportCandidates`. */
  readonly candidates: {
    page(
      householdId: string,
      query: {
        readonly accountId: string;
        readonly from: string;
        readonly to: string;
        readonly limit: number;
        readonly after?: { readonly date: string; readonly id: string };
      },
    ): Promise<readonly KnownTransaction[]>;
  };
}

export interface PlanRequest {
  readonly batchId: string;
  readonly accountId: string;
  readonly rows: readonly IncomingRow[];
  /** IMP-01 FR 16: the file's «Невдала» rows (`PlanInput.failed`); absent — none. */
  readonly failed?: readonly IncomingRow[];
  /** FR 3: the applied batch whose file has the same content (import-sessions `sameFileApplied`); null — none. */
  readonly sameFileAppliedIn: string | null;
  /** FR 4 (#655): the account is a credit card — a balance also matches by its size (`PlanInput.creditCard`). */
  readonly creditCard?: boolean;
}

export async function planImport(
  deps: PlanDeps,
  householdId: string,
  request: PlanRequest,
): Promise<readonly RowOutcome[]> {
  const window = planWindow([...request.rows, ...(request.failed ?? [])]);
  const existing: KnownTransaction[] = [];
  if (window && request.sameFileAppliedIn === null)
    for (let after: { date: string; id: string } | undefined; ;) {
      const page = await deps.candidates.page(householdId, {
        accountId: request.accountId,
        ...window,
        limit: PLAN_PAGE,
        ...(after ? { after } : {}),
      });
      existing.push(...page);
      if (existing.length > PLAN_EXISTING_MAX) throw new PlanTooLargeError();
      const last = page[page.length - 1];
      if (page.length < PLAN_PAGE || !last) break;
      after = { date: last.date, id: last.transactionId };
    }
  // IMP-18@main-flows FR 1 (#1761): the rows of the user's own table are no statement rows — the merge of a statement
  // with a table (FR 5, FR 6) never pairs two table sides. Such a file is planned as before the table's transactions
  // carried fingerprints: by the key, the table's ones as imported ones (its re-import by fingerprints is IMP-04 FR 3).
  const table = request.rows.some((r) => r.sheetFingerprint != null);
  const known = table
    ? existing.map((t) => (isSheetOnly(t) ? { ...t, sheet: false, sheetFingerprint: null } : t))
    : existing;
  // IMP-04@main-flows AC12: the doubtful pairs of the rows written as new transactions, for the decision.
  return withDoubts(request.accountId, request.rows, known, planBatch({ ...request, existing: known }));
}
