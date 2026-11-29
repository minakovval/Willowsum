import {
  changeRow,
  type Caller,
  type TransactionResult,
  type TransactionsDeps,
  type TransactionsTx,
} from "./transactions.ts";

/**
 * IMP-03@PoC FR 11, AC7 (the hold part) — the consequence of a confirmed «холд → списання» pair for the hold: it is hidden
 * (out of the list, the budget and the reports — the charge is the spend), and «Роз'єднати» shows it again. The same
 * hiding as «Приховати транзакцію» (a pending row has no journal entry; the audit entry is written), without its rule that
 * only a duplicate is hidden. A hold is never deleted: nothing in the transactions module restores a deleted row.
 */
export type HoldVisibility = "ok" | "refused";

export async function setHoldHidden(
  deps: Pick<TransactionsDeps, "accounts">,
  tx: TransactionsTx,
  caller: Caller,
  id: string,
  hidden: boolean,
): Promise<{ readonly outcome: HoldVisibility; readonly result: TransactionResult }> {
  const result = await changeRow(deps, tx, caller, id, hidden ? "hide" : "show", (current) => {
    if (current.hidden === hidden) return null;
    if (current.transfer) return "in-transfer";
    // Only a hold (pending) is hidden by a pair; a hold that has become posted since is left alone.
    if (hidden && current.status !== "pending") return "not-hideable";
    return { ...current, hidden };
  });
  return { outcome: result.kind === "ok" ? "ok" : "refused", result };
}
