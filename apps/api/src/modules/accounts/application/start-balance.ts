// ENG-07@engine FR 12: the balance a statement's operations start from, as the journal holds it. Doubtful is none: the
// person is then asked for it.
import type { AccountsDeps, AccountsTx } from "./accounts.ts";
import { nothingSince, type Settled } from "./manage.ts";

/**
 * The balance of the account's currency at the end of the day before `day` (YYYY-MM-DD), an exact decimal in the
 * journal's natural sign. Null — no opening balance dated before `day` (a journal without one holds movements, no
 * balance), or another event stands on or before the opening's day: whether a typed opening balance is the one at the
 * start or at the end of its day is not recorded, so such an event may be counted in it already. Null also when another
 * module saved money of the account after `settled` was read (`pendingPostings`): the journal does not have it yet.
 */
export async function balanceBeforeDay(
  deps: Pick<AccountsDeps, "ledger"> & Partial<Pick<AccountsDeps, "pendingPostings">>,
  tx: Pick<AccountsTx, "subaccounts">,
  householdId: string,
  accountId: string,
  currency: string,
  day: string,
  settled: Settled = { kind: "settled", ids: [] },
): Promise<string | null> {
  const subaccount = (await tx.subaccounts(householdId, accountId)).find((s) => s.currency === currency);
  if (!subaccount) return null;
  const pending = { pendingPostings: deps.pendingPostings ?? [] };
  if (!(await nothingSince(pending, householdId, accountId, settled))) return null;
  const source = { module: "accounts", id: subaccount.id };
  const [opening] = await deps.ledger.liveEntries(householdId, source, "opening-balance");
  if (!opening || opening.operationDate >= day) return null;
  const earliest = await deps.ledger.earliestOperationDate(householdId, subaccount.ledgerAccountId, [
    "opening-balance",
  ]);
  if (earliest !== null && earliest <= opening.operationDate) return null;
  const before = new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
  return (await deps.ledger.balanceAt(householdId, subaccount.ledgerAccountId, before)).toDecimalString();
}
