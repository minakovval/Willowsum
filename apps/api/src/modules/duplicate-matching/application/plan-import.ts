import {
  compareSheet,
  duplicateKey,
  isSheetOnly,
  PlanTooLargeError,
  planBatch,
  planWindow,
  withDoubts,
  type FilledBatch,
  type IncomingRow,
  type KnownTransaction,
  type OwnFiles,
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
  /**
   * IMP-05@main-flows FR 12 (#2545): the files of that batch with the same content (import-sessions `sameFileIn`); read
   * only for a consented row. Absent — unknown, no row is taken for its own earlier one.
   */
  readonly sameFileIds?: readonly string[];
  /** FR 4 (#655): the account is a credit card — a balance also matches by its size (`PlanInput.creditCard`). */
  readonly creditCard?: boolean;
  /** IMP-05@main-flows FR 12 (#2485): the earlier choices of a column (`PlanInput.filledBefore`). */
  readonly filledBefore?: readonly FilledBatch[];
  /**
   * IMP-16 FR 7: `rows` are only the skipped rows of this file of the batch, written after a rollback. The transactions
   * the batch wrote from the file's other rows are those rows' operations and hold none of these. Absent — a whole file.
   */
  readonly restoredFile?: string;
}

/**
 * IMP-04@main-flows FR 3: a transaction the re-import of a table compares with — imported from a table of this account
 * (it holds a fingerprint), shown, not merged into another. The apply's plan and the comparison of «Перевірка» read the
 * same rows, so the person sees what the apply does.
 */
export const isKnownSheetRow = (
  t: Pick<KnownTransaction, "sheetFingerprint" | "accountId" | "hidden" | "merged">,
  accountId: string,
): boolean => t.sheetFingerprint != null && t.accountId === accountId && !t.hidden && !t.merged;

export async function planImport(
  deps: PlanDeps,
  householdId: string,
  request: PlanRequest & { readonly ownFiles?: OwnFiles },
): Promise<readonly RowOutcome[]> {
  // IMP-05@main-flows FR 12 (#2485): of a file applied before, a filled row the person consented to is planned as a row of
  // another file; the others stay «уже імпортовано». The ordinary rows are planned with it (#2545): each is the operation
  // of its own recorded transaction, which is therefore not the consented row's. A consented row holds the one its own row
  // of that file was recorded as, so it is not written twice.
  const consented = new Set(
    request.sameFileAppliedIn === null ? [] : request.rows.filter((r) => r.consented).map((r) => r.row),
  );
  if (consented.size > 0) {
    const own = await planImport(deps, householdId, {
      ...request,
      rows: request.rows.filter((r) => r.consented || !r.filled),
      failed: [],
      sameFileAppliedIn: null,
      ownFiles: { batchId: request.sameFileAppliedIn!, fileIds: request.sameFileIds ?? [] },
    });
    const byRow = new Map(own.filter((o) => consented.has(o.row)).map((o) => [o.row, o]));
    return planBatch({ ...request, existing: [] }).map((o) => byRow.get(o.row) ?? o);
  }
  const restored = new Set(request.rows.map((r) => r.row));
  const ofOtherRow = (t: KnownTransaction) =>
    request.restoredFile !== undefined &&
    t.importBatchId?.toLowerCase() === request.batchId.toLowerCase() &&
    t.importRow?.fileId.toLowerCase() === request.restoredFile.toLowerCase() &&
    !restored.has(t.importRow.row);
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
      for (const t of page) if (!ofOtherRow(t)) existing.push(t);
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
  // IMP-18@main-flows FR 1, FR 2; IMP-04@main-flows FR 3 (scenario 5): a table row whose fingerprint a transaction of the
  // account holds is that transaction («Без змін»), and a row that differs from one such transaction nothing else claims
  // in exactly one field is that transaction changed («Змінені», its value goes by «Взяти», never as a new row) — both are
  // matched first, so the key (which has no category) never pairs them with another row and they stay unwritten.
  const heldBy = new Map<number, string>();
  if (table) {
    const holders = existing.filter((t) => isKnownSheetRow(t, request.accountId));
    const compared = compareSheet(
      request.rows.flatMap((r) =>
        r.sheetFingerprint != null
          ? [
              {
                row: r.row,
                accountId: request.accountId,
                fingerprint: r.sheetFingerprint,
                oldFingerprint: r.oldSheetFingerprint,
              },
            ]
          : [],
      ),
      holders.map((t) => ({
        transactionId: t.transactionId,
        accountId: t.accountId,
        fingerprint: t.sheetFingerprint!,
      })),
    );
    for (const g of compared.rows) if (g.kind !== "new") heldBy.set(g.row, g.of);
  }
  const taken = new Set(heldBy.values());
  const rows = request.rows.filter((r) => !heldBy.has(r.row));
  const rest = known.filter((t) => !taken.has(t.transactionId));
  // IMP-04@main-flows AC12: the doubtful pairs of the rows written as new transactions, for the decision.
  const planned = withDoubts(request.accountId, rows, rest, planBatch({ ...request, rows, existing: rest }));
  if (heldBy.size === 0) return planned;
  // FR 2: the occurrence of each row among all the file's rows with its key (as `planBatch` counts it).
  const occurrence = new Map<number, number>();
  const seen = new Map<string, number>();
  for (const r of [...request.rows].sort((a, b) => a.row - b.row)) {
    const k = duplicateKey(request.accountId, r);
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    occurrence.set(r.row, n);
  }
  const held: RowOutcome[] = [...heldBy].map(([row, of]) => ({
    row,
    occurrence: occurrence.get(row)!,
    kind: "duplicate",
    of,
  }));
  return [
    ...planned.map((o): RowOutcome => {
      const n = occurrence.get(o.row) ?? o.occurrence;
      return o.kind === "import" || o.kind === "repeat"
        ? { ...o, occurrence: n, kind: n > 1 ? "repeat" : "import" }
        : { ...o, occurrence: n };
    }),
    ...held,
  ].sort((a, b) => a.row - b.row);
}
