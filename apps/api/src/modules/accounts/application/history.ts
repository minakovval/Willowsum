import type { Money } from "@willowsum/domain-kernel";
import {
  balanceHistoryDates,
  shownBalance,
  type BalanceHistoryStep,
  type BalanceRange,
} from "../domain/index.ts";
import type { AccountsDeps, AccountsTx } from "./accounts.ts";

/** GRID-02@PoC FR 16: the account card's balance chart for one range, per currency of the account. */
export interface BalanceHistory {
  readonly range: BalanceRange;
  readonly step: BalanceHistoryStep;
  readonly from: string;
  readonly to: string;
  readonly currencies: readonly {
    readonly currency: string;
    /** The balance at the end of each date, shown as the card shows it (a debt negative); the last is today's. */
    readonly points: readonly { readonly date: string; readonly balance: Money }[];
    /** The change over the range: the last point minus the first («+120 € за 3 місяці»). */
    readonly change: Money;
  }[];
}

/**
 * The balance chart of an account (GRID-02@PoC FR 16) from the same reads as the card's balance (`accountView`): per
 * subaccount, the journal's balance at the end of each date — so whatever the journal does not hold (a deleted or
 * rolled-back row's reversed entry, a merged-away duplicate) is not in the line, and a transfer moves it exactly as it
 * moves the balance — plus, for a loan, the interest calculated on its payments that the journal lacks (FIN-01 FR 26),
 * shown with the card's sign. Today is the last point, so it equals the card's balance. Null — no such account in the
 * caller's space, as for the card. One database transaction of the journal per currency; the dates are bounded by
 * `balanceHistoryDates`.
 */
export async function balanceHistory(
  deps: {
    readonly ledger: Pick<AccountsDeps["ledger"], "balancesAt">;
    readonly today: AccountsDeps["today"];
    readonly loanInterest?: AccountsDeps["loanInterest"];
  },
  tx: Pick<AccountsTx, "account" | "subaccounts">,
  householdId: string,
  accountId: string,
  range: BalanceRange,
): Promise<BalanceHistory | null> {
  const account = await tx.account(householdId, accountId);
  if (!account) return null;
  const { step, dates } = balanceHistoryDates(range, await deps.today(householdId), account.openedOn);
  const subaccounts = await tx.subaccounts(householdId, accountId);
  const carried =
    account.kind === "loan" && deps.loanInterest
      ? await deps.loanInterest.carriedAt(householdId, dates)
      : null;
  const currencies = [];
  for (const s of subaccounts) {
    const journal = await deps.ledger.balancesAt(householdId, s.ledgerAccountId, dates);
    const points = dates.map((date, i) => {
      const interest = carried?.[i]?.get(s.ledgerAccountId);
      const balance = interest ? journal[i]!.plus(interest) : journal[i]!;
      return { date, balance: shownBalance(account.kind, balance) };
    });
    currencies.push({
      currency: s.currency,
      points,
      change: points.at(-1)!.balance.minus(points[0]!.balance),
    });
  }
  return { range, step, from: dates[0]!, to: dates.at(-1)!, currencies };
}
