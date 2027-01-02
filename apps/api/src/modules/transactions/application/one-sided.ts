import {
  autoMarkedOneSided,
  decidedOneSided,
  flaggedOneSided,
  oneSidedIssues,
  type FieldIssue,
} from "../domain/index.ts";
import { mayReturnToQueue } from "../domain/release.ts";
import { transactionAuditValues, type TransactionHandOff } from "./hand-off.ts";
import type { Caller, TransactionsDeps, TransactionsTx } from "./transactions.ts";
import { anyClosed, type InTransactions, type TransferResult } from "./transfers.ts";
import type { StoredTransaction } from "./stored.ts";

/**
 * IMP-03@PoC FR 14, FR 15, FR 22 — the one-sided transfer (domain/one-sided.ts). «Це переказ» and «Це не переказ» are
 * the user's (`decideOneSided`); the flag is the system's (`flagOneSided`, run by module transfer-matching after new
 * transactions arrive and on «Шукати пари знову»). Each change is the row's: its version, its hand-off and its audit
 * entry (`oneSidedTransfer`, FR 19); the journal does not change — the money still left or reached the account, only the
 * budget's view of it changes (FR 22).
 */

export async function writeOneSided(
  tx: TransactionsTx,
  actorAccountId: string | null,
  householdId: string,
  current: StoredTransaction,
  next: StoredTransaction["oneSided"],
  /** The row to write the state on when it differs from `current` in more (the audit entry shows it all). */
  changed: StoredTransaction = current,
): Promise<{ row: StoredTransaction; handOff: TransactionHandOff }> {
  const row = await tx.update(householdId, { ...changed, oneSided: next, version: current.version + 1 });
  const handOff: TransactionHandOff = {
    transactionId: row.id,
    actorAccountId,
    action: "one-sided",
    version: row.version,
    audit: transactionAuditValues("one-sided", current, row),
  };
  await tx.enqueueHandOff(householdId, handOff);
  return { row, handOff };
}

/**
 * «Це переказ» (`isTransfer` true: neither income nor expense, FR 22) or «Це не переказ» (false: the flag is gone and
 * never set again, FR 14) on `id` — flagged or not (FR 24: with no candidates the user marks it a one-sided transfer). A
 * transaction of the space, posted, shown, not split, not merged, in no transfer, not zero (400 with the codes of
 * «Позначити як переказ»); its account active (409 `ACCOUNT_CLOSED`). The same decision again — nothing changes.
 */
export async function decideOneSided(
  deps: TransactionsDeps,
  inTransactions: InTransactions,
  caller: Caller,
  id: string,
  isTransfer: boolean,
): Promise<TransferResult> {
  const householdId = caller.householdId;
  return inTransactions(async (tx) => {
    const current = await tx.lock(householdId, id);
    if (!current) return { kind: "not-found" };
    const issues = oneSidedIssues(current);
    if (issues.length > 0)
      return {
        kind: "invalid",
        issues: issues.map((issue): FieldIssue => ({ field: "transactionId", issue })),
      };
    const next = decidedOneSided(current.oneSided, isTransfer);
    if (current.oneSided?.state === next.state) return { kind: "ok", transaction: current, handOffs: [] };
    if (await anyClosed(deps, tx, householdId, [current])) return { kind: "closed" };
    const { row, handOff } = await writeOneSided(tx, caller.accountId, householdId, current, next);
    return { kind: "ok", transaction: row, handOffs: [handOff] };
  });
}

/**
 * BUD-12@PoC FR 17 (#3025): whether `row`, for which `domain/release.ts` `mayReturnToQueue` holds, left «До розбору» by
 * itself and no person has set its category since. Asked with no transaction open: the answer comes from other modules'
 * pools, and module categorization waits for this one's inside its own transaction.
 */
export type ReleasedBySystem = (householdId: string, row: StoredTransaction) => Promise<boolean>;

/**
 * The system's flag «односторонній переказ» on each of `items` (FR 14, FR 15) that is still free (posted, shown, not
 * split, not merged, in no transfer) and never had a state — a dismissed one never again; the others are skipped. Each
 * in its own transactions transaction, so one refusal never undoes the others. The audit entry is the caller's (the
 * user whose import or search ran it; null — the system's: a category rule on a new transaction, BUD-21 FR 16). The flagged ids, with the hand-offs to run once committed.
 *
 * BUD-12@PoC FR 17 (#3025): the release from «До розбору» may run before this flag; a row it took out goes back, in the
 * same write, so the entry of the flag shows it. Transfers stay in the queue.
 */
export async function flagOneSided(
  inTransactions: InTransactions,
  releasedBySystem: ReleasedBySystem,
  caller: { readonly householdId: string; readonly accountId: string | null },
  items: readonly {
    readonly transactionId: string;
    readonly evidence: readonly string[];
    /** IMP-03 FR 15, AC15: marked «Це переказ» at once (a known own source) instead of flagged. */
    readonly mark?: boolean | undefined;
  }[],
): Promise<{ flagged: string[]; handOffs: TransactionHandOff[] }> {
  const householdId = caller.householdId;
  const flagged: string[] = [];
  const handOffs: TransactionHandOff[] = [];
  for (const item of items) {
    // One transaction; a second one when the row may go back: the first writes nothing, the release is asked about with
    // the row let go, and the row is locked and judged again. The answer is of version 2, the only one that may go back.
    let released: boolean | undefined;
    const flagLocked = () =>
      inTransactions(async (tx) => {
        const current = await tx.lock(householdId, item.transactionId);
        if (!current || oneSidedIssues(current).length > 0) return null;
        const next = item.mark
          ? autoMarkedOneSided(current.oneSided, item.evidence)
          : flaggedOneSided(current.oneSided, item.evidence);
        if (next === null) return null;
        const mayReturn = mayReturnToQueue(current);
        if (mayReturn && released === undefined) return { ask: current };
        const row: StoredTransaction = mayReturn && released ? { ...current, review: "queued" } : current;
        return writeOneSided(tx, caller.accountId, householdId, current, next, row);
      });
    let done = await flagLocked();
    if (done && "ask" in done) {
      released = await releasedBySystem(householdId, done.ask);
      done = await flagLocked();
    }
    if (done && !("ask" in done)) {
      flagged.push(done.row.id);
      handOffs.push(done.handOff);
    }
  }
  return { flagged, handOffs };
}
