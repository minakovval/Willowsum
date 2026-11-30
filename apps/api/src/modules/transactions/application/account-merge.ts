import { accountMergeDuplicate } from "../domain/index.ts";
import { transactionAuditValues, type TransactionHandOff } from "./hand-off.ts";
import type { StoredTransaction } from "./stored.ts";
import type { TransactionsTx } from "./transactions.ts";

/**
 * FIN-12@PoC FR 12, AC8, EC2 («Об'єднати з іншим рахунком», for module accounts' `MergeTransactions`): every live
 * transaction of the merged account moves to the kept account's subaccount of its currency, in one transactions
 * transaction under both accounts' money locks and every row's lock. One the kept account already has — the same date,
 * amount and description (domain accountMergeDuplicate) — is merged into it: hidden, `mergedInto` set, so its journal
 * event is reversed («Роз'єднати» gives it back, FIN-03 EC4). Transfers (owner decision 2026-11-28, 2 а): one to a
 * third account moves with its side (the outflow's hand-off corrects the event onto the kept account); one between the
 * two accounts stops being a transfer — both sides land on the kept account, each with its own event, so the totals
 * stay the same — and is counted in `dissolved`. Each changed row has its hand-off, run by the caller once this commits.
 * Idempotent: a moved row is on the kept account and is not read again.
 */
export async function moveAccountTransactions(
  tx: TransactionsTx,
  householdId: string,
  input: {
    readonly fromAccountId: string;
    readonly toAccountId: string;
    readonly subaccounts: readonly {
      readonly currency: string;
      readonly from: string;
      readonly to: string;
    }[];
    readonly actorAccountId: string;
  },
): Promise<{
  readonly moved: number;
  readonly duplicates: number;
  readonly dissolved: number;
  readonly handOffs: TransactionHandOff[];
}> {
  const [first, second] = [input.fromAccountId, input.toAccountId].sort() as [string, string];
  await tx.lockAccounts(householdId, [first, second]);
  const firstRows = await tx.lockOnAccount(householdId, first);
  const secondRows = await tx.lockOnAccount(householdId, second);
  const [movedRows, keptRows] =
    first === input.fromAccountId ? [firstRows, secondRows] : [secondRows, firstRows];
  const target = new Map(input.subaccounts.map((s) => [s.from, s.to]));
  const rows = new Map([...movedRows, ...keptRows].map((r) => [r.id, r]));
  const taken = new Set<string>();
  const handOffs: TransactionHandOff[] = [];
  let duplicates = 0;
  const dissolved = new Set<string>();

  const write = async (
    before: StoredTransaction,
    change: Partial<StoredTransaction>,
    action: TransactionHandOff["action"],
    transferId?: string,
  ) => {
    const after = await tx.update(householdId, { ...before, ...change, version: before.version + 1 });
    const handOff: TransactionHandOff = {
      transactionId: after.id,
      actorAccountId: input.actorAccountId,
      action,
      version: after.version,
      ...(transferId ? { transferId } : {}),
      audit: transactionAuditValues(action, before, after),
    };
    await tx.enqueueHandOff(householdId, handOff);
    handOffs.push(handOff);
    rows.set(after.id, after);
  };
  const moveTo = (row: StoredTransaction): Partial<StoredTransaction> => {
    const subaccountId = target.get(row.subaccountId);
    // Every currency of the merged account is one of the kept one's (accounts' mergePlan); should one not be, retried.
    if (subaccountId === undefined)
      throw new Error("the merged transaction's currency is not on the kept account");
    return { accountId: input.toAccountId, subaccountId };
  };

  for (const original of movedRows) {
    const row = rows.get(original.id)!;
    if (row.accountId === input.toAccountId) continue; // moved with its pair already
    const link = row.transfer;
    if (link === null) {
      const place = moveTo(row);
      const duplicate = accountMergeDuplicate(row, place.subaccountId!, keptRows, taken);
      if (duplicate) {
        taken.add(duplicate.id);
        duplicates += 1;
        await write(row, { ...place, hidden: true, mergedInto: duplicate.id }, "merge");
      } else await write(row, place, "update");
      continue;
    }
    const otherId = link.outflowId === row.id ? link.inflowId : link.outflowId;
    const other = rows.get(otherId);
    if (other) {
      // Between the two accounts: no transfer any more. The outflow first, as «Прибрати позначку» (transfers.ts).
      const [outflow, inflow] = link.outflowId === row.id ? [row, other] : [other, row];
      for (const side of [outflow, inflow]) {
        const place = side.accountId === input.fromAccountId ? moveTo(side) : {};
        await write(side, { ...place, transfer: null }, "untransfer", link.id);
      }
      await tx.removeTransfer(householdId, link.id);
      dissolved.add(link.id);
      continue;
    }
    // To or from a third account: the side moves, and the outflow's hand-off moves the event (hand-off.ts).
    await write(row, moveTo(row), "update", link.id);
    if (link.outflowId === otherId) {
      const outflow = await tx.lock(householdId, otherId);
      if (!outflow) throw new Error("the transfer's other side is not there");
      await write(outflow, {}, "update", link.id);
    }
  }
  const moved = movedRows.length - duplicates;
  return { moved, duplicates, dissolved: dissolved.size, handOffs };
}
