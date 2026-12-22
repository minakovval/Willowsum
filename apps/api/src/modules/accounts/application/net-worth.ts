import type { Money } from "@willowsum/domain-kernel";
import type { Ledger } from "../../ledger/index.ts";
import { countsInNetWorth, groupOf, netByCurrency, shownBalance } from "../domain/index.ts";
import type { LoanInterest, StoredAccount, StoredSubaccount } from "./accounts.ts";

/** What counts in net worth on one date: each sum is per currency, in the order the currencies first appear. */
export interface Holdings {
  readonly date: string;
  /** The balances of the «cash» accounts (an overdraft is negative). */
  readonly assets: readonly Money[];
  /** The debt of the «credit» accounts, positive when owed. */
  readonly liabilities: readonly Money[];
  /** Assets less debts, netted per currency before any conversion, as «net worth» of the accounts summary. */
  readonly net: readonly Money[];
}

/**
 * Net worth's balances on each of `dates` (none after `today`), from the holder's side (a debt negative), with the
 * same rules as the accounts summary: «Враховувати в net worth» (hidden accounts too), a loan's calculated interest
 * the journal lacks (FIN-01 FR 26). A closed account is out of today's sum (FIN-12 FR 10) and counts on an earlier
 * date before its closing. The flag is the account's current one for every date (it is not dated).
 */
export async function netWorthHoldings(
  deps: { readonly ledger: Pick<Ledger, "balancesAt">; readonly loanInterest?: LoanInterest },
  householdId: string,
  accounts: readonly StoredAccount[],
  subaccounts: readonly StoredSubaccount[],
  dates: readonly string[],
  today: string,
): Promise<Holdings[]> {
  const counted = accounts.filter((a) => a.inNetWorth);
  const byId = new Map(counted.map((a) => [a.id, a]));
  const carried =
    deps.loanInterest && counted.some((a) => a.kind === "loan")
      ? await deps.loanInterest.carriedAt(householdId, dates)
      : null;
  const series: { account: StoredAccount; balances: Money[] }[] = [];
  for (const sub of subaccounts) {
    const account = byId.get(sub.accountId);
    if (!account) continue;
    const journal = await deps.ledger.balancesAt(householdId, sub.ledgerAccountId, dates);
    series.push({
      account,
      balances: journal.map((balance, i) => {
        const interest = account.kind === "loan" ? carried?.[i]?.get(sub.ledgerAccountId) : undefined;
        return shownBalance(account.kind, interest ? balance.plus(interest) : balance);
      }),
    });
  }
  return dates.map((date, i) => {
    const held = series.filter(
      ({ account }) =>
        countsInNetWorth(account) || (date < today && account.closedOn !== null && account.closedOn > date),
    );
    const of = (group: "cash" | "credit") =>
      held.filter(({ account }) => groupOf(account.kind) === group).map((s) => s.balances[i]!);
    return {
      date,
      assets: netByCurrency(of("cash")),
      liabilities: netByCurrency(of("credit").map((m) => m.negated())),
      net: netByCurrency(held.map((s) => s.balances[i]!)),
    };
  });
}
