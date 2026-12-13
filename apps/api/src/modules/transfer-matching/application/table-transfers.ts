import { tableTransferPairs, type SingleTransaction } from "../domain/index.ts";

/**
 * IMP-03@main-flows FR 1, FR 2, FR 4, AC1 (G6 part 3): right after an import batch is applied, the transfers the user's
 * own table marked and whose two sides are both in the batch are recorded as confirmed transfers — the transactions
 * module's «Позначити як переказ» (the same mark, journal event and audit entry as «Підтвердити»; the amounts are counted
 * once: the mark makes the two sides one transfer). One side only — nothing here: the space's proposals (`listProposals`)
 * and the one-sided check (`flagOneSidedTransfers`) handle it (FR 2, FR 3). Idempotent: a pair already marked is no
 * longer free, so «Шукати пари знову» marks nothing twice; a pair the mark refuses (a side changed or an account closed
 * meanwhile) stays a proposal.
 */

/** The most batch rows one run reads; a bigger batch is paired in the next run (the paired ones leave the list). */
export const TABLE_SIDES_MAX = 20_000;

export interface TableTransferDeps {
  /** The transactions module's `TransferCandidates.tableTransferSides`. */
  readonly tableSides: (
    householdId: string,
    batchId: string,
    limit: number,
  ) => Promise<readonly SingleTransaction[]>;
  /** Whether transfers (`transactions.transfers`) are on for the space; off — nothing is marked. */
  readonly enabled: (householdId: string) => Promise<boolean>;
  /** The transactions module's `TransferMarking.mark`: true — marked now; false — refused, nothing changed. */
  readonly mark: (
    householdId: string,
    actorAccountId: string,
    outflowId: string,
    inflowId: string,
  ) => Promise<boolean>;
}

/** How many pairs were marked. */
export async function markTableTransfers(
  deps: TableTransferDeps,
  householdId: string,
  actorAccountId: string,
  batchId: string,
): Promise<number> {
  if (!(await deps.enabled(householdId))) return 0;
  const sides = await deps.tableSides(householdId, batchId, TABLE_SIDES_MAX);
  let marked = 0;
  for (const p of tableTransferPairs(sides))
    if (await deps.mark(householdId, actorAccountId, p.outflow.transactionId, p.inflow.transactionId))
      marked++;
  return marked;
}
