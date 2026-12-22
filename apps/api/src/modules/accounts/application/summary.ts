import { Money } from "@willowsum/domain-kernel";
import type { ReportedAmount, ReportedTotal } from "../../fx-rates/index.ts";
import { availableCredit, termsMissing } from "../../liabilities/index.ts";
import {
  accountState,
  countsInGroup,
  countsInNetWorth,
  groupOf,
  inMoneyTogether,
  maskedNumber,
  netByCurrency,
  shownBalance,
  wholePercents,
  type AccountGroup,
  type AccountKind,
  type AccountState,
} from "../domain/index.ts";
import type { AccountsDeps, StoredAccount, StoredSubaccount } from "./accounts.ts";

/**
 * «Гроші разом» and the list of «Рахунки» (FIN-01@PoC FR 13, FR 14, FR 18, FR 19, FR 21, FR 22; wave 2 row 12). Every
 * balance is the ledger's (the sum of postings up to today, business rule), read only for the ledger accounts that the
 * space's subaccounts point to (lead decision, #210): a ledger account no account names — a service account or an
 * orphan of a failed create — is never summed or shown. Amounts stay in their currency; the profile currency's value
 * is fx-rates' (`FxReporting.total`: the NBU rate of today or the latest earlier one, «приблизно» when it is older than
 * 3 calendar days — VAL-04, not repeated here). Closed accounts are left out of every total and listed only on request.
 */

/** A sum in the profile currency as fx-rates reports it (unrounded; null only when no amount has a rate — never 0). */
export interface ReportedSum {
  readonly total: Money | null;
  /** «приблизно»: a rate older than 3 calendar days, or an amount without any rate left out. */
  readonly approximate: boolean;
  /** Amounts left out of the total for want of any rate («Курс недоступний»). */
  readonly unavailableCount: number;
}

/** An amount in its own currency with its value in the profile currency and the rate's date. */
export interface ConvertedAmount {
  readonly currency: string;
  readonly amount: Money;
  /** Null without any rate; the amount itself for the profile currency. */
  readonly equivalent: Money | null;
  /** The date of the NBU rate used; null when nothing was converted. */
  readonly rateDate: string | null;
  readonly approximate: boolean;
  /** A currency with restricted convertibility (VAL-04): «Офіційний курс, ринковий може відрізнятися». */
  readonly restricted: boolean;
}

/** One currency of the «Гроші разом» bar and legend (FR 18). */
export interface CurrencyShare extends ConvertedAmount {
  /** Whole percent of the bar; null without a segment (no rate, or not positive). */
  readonly percent: number | null;
}

export interface AccountsSummary {
  /** The profile currency (the space's reporting currency). */
  readonly currency: string;
  readonly moneyTogether: ReportedSum & {
    /** Amounts at a rate older than 3 calendar days (VAL-04 edge case 2). */
    readonly staleRateCount: number;
    /** «курс НБУ на <дата>»: the source and the earliest rate date used; null when nothing was converted. */
    readonly rate: { readonly source: string; readonly date: string } | null;
    /** Largest equivalent first; currencies without a rate last. */
    readonly breakdown: readonly CurrencyShare[];
  };
  /**
   * The «Готівкові» header (FR 14; board S-050, #424): the cash accounts' total in the profile currency, so «Гроші
   * разом» reads «{cash} готівкові − {credit} кредитні» without summing in the browser.
   */
  readonly cash: ReportedSum;
  /** The «Кредитні» header (FR 19): what is owed on cards, and «Кредити: −<сума>»; both positive debts. */
  readonly credit: { readonly cardDebt: ReportedSum; readonly loanDebt: ReportedSum };
  /** «Джерела даних» (FR 21): active accounts per source. */
  readonly sources: { readonly import: number; readonly manual: number };
  /**
   * Net worth of the accounts (FIN-12@accounts FR 10, AC9; FIN-01 business rules): every active account whose
   * «Враховувати в net worth» is on — a hidden one too — in the profile currency, a card's and a loan's debt negative.
   */
  readonly netWorth: ReportedSum;
  /** «Приховані · N» at the end of each group (FIN-12@accounts FR 10): active hidden accounts per group. */
  readonly hidden: { readonly cash: number; readonly credit: number };
}

/** A row of «Рахунки» (FR 13, FR 14, FR 16, FR 19). */
export interface AccountListItem {
  readonly id: string;
  readonly kind: AccountKind;
  readonly group: AccountGroup;
  readonly name: string;
  readonly institution: { readonly name: string; readonly country: string } | null;
  readonly number: { readonly last4: string; readonly masked: string } | null;
  readonly status: "active" | "closed";
  readonly closedOn: string | null;
  readonly source: "manual" | "import";
  /** The latest balance date the account has (lead decision 2026-11-14). */
  readonly updatedOn: string;
  /** «Обране» (FIN-01 FR 20): the page shows it at the top of its group; the list keeps the order of adding. */
  readonly favourite: boolean;
  /** «Приховати» (FIN-12@accounts FR 10): the page shows it only under «Приховані · N» of its group. */
  readonly hidden: boolean;
  /** «Враховувати в net worth» (FIN-12@accounts FR 10). */
  readonly includeInNetWorth: boolean;
  /** «Активний», «Прихований», «Закритий» (FIN-12@accounts FR 11): set only by the user. */
  readonly state: AccountState;
  /** The account's balance in the profile currency (a debt negative). */
  readonly inProfileCurrency: ReportedSum;
  /** Per subaccount: its balance in its own currency, then in the profile currency. */
  readonly currencies: readonly ConvertedAmount[];
  readonly creditCard: {
    readonly creditLimit: Money | null;
    /** FIN-01 FR 19: the stored number of days, shown as «пільговий період N днів»; no date, nothing computed. */
    readonly gracePeriodDays: number | null;
    readonly debt: Money;
    readonly available: Money | null;
  } | null;
  readonly loan: {
    readonly annualRate: string | null;
    readonly monthlyPayment: Money | null;
    readonly rateVariable: boolean;
    readonly debt: Money;
    /** «Додайте ставку і платіж» (FIN-12 FR 5, AC12). */
    readonly termsMissing: boolean;
  } | null;
}

/** Where a page of the list starts: after this account in the order the accounts were added (created, id). */
export interface ListPosition {
  readonly id: string;
}

/** What the summary and the list read from the accounts schema, bound to the caller's space. */
export interface AccountsListTx {
  /** Accounts in the order (created, id); active only unless `includeClosed`. */
  listAccounts(
    householdId: string,
    filter: {
      readonly includeClosed: boolean;
      /** FIN-12@accounts FR 10: hidden accounts too (`include`, the default of callers before it), none, or only them. */
      readonly hidden?: HiddenFilter;
      readonly kinds: readonly AccountKind[] | null;
      readonly after: ListPosition | null;
      readonly limit: number | null;
    },
  ): Promise<StoredAccount[]>;
  /** The subaccounts of these accounts, by account and position. */
  subaccountsOf(householdId: string, accountIds: readonly string[]): Promise<StoredSubaccount[]>;
}

export type HiddenFilter = "include" | "exclude" | "only";

type SummaryDeps = Pick<AccountsDeps, "fx" | "today" | "reportingCurrency" | "loanInterest"> & {
  readonly ledger: Pick<AccountsDeps["ledger"], "balancesOn">;
  readonly liabilities: Pick<AccountsDeps["liabilities"], "forAccounts">;
};

interface Balanced {
  readonly account: StoredAccount;
  readonly subaccounts: readonly { readonly sub: StoredSubaccount; readonly balance: Money }[];
}

/**
 * Today's ledger balance of each subaccount, shown from the holder's side (a debt negative); a loan's with the interest
 * calculated on its payments that the journal lacks (FIN-01 FR 26). Every input is read for all the accounts at once —
 * the statements do not grow with the accounts (NFR-04 business rules: no N+1).
 */
async function withBalances(
  deps: SummaryDeps,
  tx: Pick<AccountsListTx, "subaccountsOf">,
  householdId: string,
  accounts: readonly StoredAccount[],
  today: string,
): Promise<Balanced[]> {
  const subs =
    accounts.length === 0
      ? []
      : await tx.subaccountsOf(
          householdId,
          accounts.map((a) => a.id),
        );
  const carried =
    deps.loanInterest && accounts.some((a) => a.kind === "loan")
      ? await deps.loanInterest.carried(householdId, today)
      : new Map<string, Money>();
  const byAccount = new Map<string, StoredSubaccount[]>();
  for (const s of subs) byAccount.set(s.accountId, [...(byAccount.get(s.accountId) ?? []), s]);
  const grouped = accounts.map((account) => {
    const own = byAccount.get(account.id) ?? [];
    // Every account has its main currency (position 0); none would be a broken invariant, not an empty account.
    if (own.length === 0) throw new Error("account without a currency");
    return { account, own };
  });
  const journals = await deps.ledger.balancesOn(
    householdId,
    grouped.flatMap(({ own }) => own.map((s) => ({ accountId: s.ledgerAccountId, date: today }))),
  );
  let at = 0;
  return grouped.map(({ account, own }) => ({
    account,
    subaccounts: own.map((sub) => {
      const journal = journals[at++]!;
      const interest = account.kind === "loan" ? carried.get(sub.ledgerAccountId) : undefined;
      return { sub, balance: shownBalance(account.kind, interest ? journal.plus(interest) : journal) };
    }),
  }));
}

function converted(item: ReportedAmount): ConvertedAmount {
  const currency = item.original.currency;
  switch (item.kind) {
    case "reporting-currency":
      return {
        currency,
        amount: item.original,
        equivalent: item.value,
        rateDate: null,
        approximate: false,
        restricted: false,
      };
    case "converted":
      return {
        currency,
        amount: item.original,
        equivalent: item.value,
        rateDate: item.conversion.rateDate,
        approximate: item.conversion.approximate,
        restricted: item.restricted,
      };
    case "rate-unavailable":
      return {
        currency,
        amount: item.original,
        equivalent: null,
        rateDate: null,
        approximate: false,
        restricted: false,
      };
  }
}

const reportedSum = (t: ReportedTotal): ReportedSum => ({
  total: t.total,
  approximate: t.approximate,
  unavailableCount: t.unavailableCount,
});

/** Balances «today» (no date: the latest rate) in the profile currency, one rate query. */
function reportedAt(deps: SummaryDeps, amounts: readonly Money[], today: string): Promise<ReportedTotal> {
  return deps.fx.total(
    amounts.map((amount) => ({ amount, date: null })),
    deps.reportingCurrency,
    { today },
  );
}

/** «Гроші разом», the «Кредитні» header and «Джерела даних» of the caller's space (active accounts only). */
export async function accountsSummary(
  deps: SummaryDeps,
  tx: AccountsListTx,
  householdId: string,
): Promise<AccountsSummary> {
  const accounts = await tx.listAccounts(householdId, {
    includeClosed: false,
    kinds: null,
    after: null,
    limit: null,
  });
  // One «today» for the balances and for the rates they are converted at (ARC-03 FR 7).
  const date = await deps.today(householdId);
  const balanced = await withBalances(deps, tx, householdId, accounts, date);
  // «Гроші разом» and the group headers sum what the groups show: a hidden account is out (FIN-12@accounts FR 10).
  const balancesWhere = (keep: (kind: AccountKind) => boolean) =>
    balanced
      .filter((b) => countsInGroup(b.account) && keep(b.account.kind))
      .flatMap((b) => b.subaccounts.map((s) => s.balance));
  const netWorthBalances = balanced
    .filter((b) => countsInNetWorth(b.account))
    .flatMap((b) => b.subaccounts.map((s) => s.balance));

  const nets = netByCurrency(balancesWhere(inMoneyTogether));
  const debts = (kind: AccountKind) =>
    netByCurrency(balancesWhere((k) => k === kind).map((m) => m.negated()));
  const [together, cashOnly, cards, loans, worth] = await Promise.all([
    reportedAt(deps, nets, date),
    reportedAt(deps, netByCurrency(balancesWhere((k) => groupOf(k) === "cash")), date),
    reportedAt(deps, debts("credit-card"), date),
    reportedAt(deps, debts("loan"), date),
    reportedAt(deps, netByCurrency(netWorthBalances), date),
  ]);
  const hiddenIn = (group: AccountGroup) =>
    accounts.filter((a) => a.hidden && groupOf(a.kind) === group).length;

  const items = together.items.map(converted);
  const ordered = [...items].sort((a, b) => {
    if (a.equivalent === null || b.equivalent === null)
      return a.equivalent === b.equivalent
        ? a.currency.localeCompare(b.currency)
        : a.equivalent === null
          ? 1
          : -1;
    return b.equivalent.compare(a.equivalent) || a.currency.localeCompare(b.currency);
  });
  const percents = wholePercents(ordered.map((i) => i.equivalent?.amount ?? null));
  const rated = items.filter((i) => i.rateDate !== null);
  const earliest = rated.reduce<ConvertedAmount | null>(
    (min, i) => (min === null || i.rateDate! < min.rateDate! ? i : min),
    null,
  );
  const source = earliest
    ? together.items.find((i) => i.kind === "converted" && i.original.currency === earliest.currency)
    : undefined;

  return {
    currency: deps.reportingCurrency,
    moneyTogether: {
      ...reportedSum(together),
      staleRateCount: together.staleRateCount,
      rate:
        earliest && source?.kind === "converted"
          ? { source: source.conversion.source, date: earliest.rateDate! }
          : null,
      breakdown: ordered.map((i, n) => ({ ...i, percent: percents[n] ?? null })),
    },
    cash: reportedSum(cashOnly),
    credit: { cardDebt: reportedSum(cards), loanDebt: reportedSum(loans) },
    sources: {
      import: accounts.filter((a) => a.source === "import").length,
      manual: accounts.filter((a) => a.source === "manual").length,
    },
    netWorth: reportedSum(worth),
    hidden: { cash: hiddenIn("cash"), credit: hiddenIn("credit") },
  };
}

/** A page of «Рахунки»: one group or both, closed accounts only with «Показати закриті» (FR 22). */
export async function accountsPage(
  deps: SummaryDeps,
  tx: AccountsListTx,
  householdId: string,
  query: {
    readonly group: AccountGroup | null;
    readonly includeClosed: boolean;
    readonly hidden?: HiddenFilter;
    readonly after: ListPosition | null;
    readonly limit: number;
  },
): Promise<{ readonly items: AccountListItem[]; readonly next: ListPosition | null }> {
  const kinds =
    query.group === null
      ? null
      : query.group === "credit"
        ? (["credit-card", "loan"] as const)
        : (["current", "savings", "deposit", "cash"] as const);
  const rows = await tx.listAccounts(householdId, {
    includeClosed: query.includeClosed,
    hidden: query.hidden ?? "include",
    kinds,
    after: query.after,
    // One more row tells whether a next page exists.
    limit: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  const date = await deps.today(householdId);
  const balanced = await withBalances(deps, tx, householdId, page, date);
  const reported = await reportedAt(
    deps,
    balanced.flatMap((b) => b.subaccounts.map((s) => s.balance)),
    date,
  );
  const creditIds = page.filter((a) => groupOf(a.kind) === "credit").map((a) => a.id);
  const liabilities = creditIds.length
    ? await deps.liabilities.forAccounts(householdId, creditIds)
    : new Map<string, never>();
  let at = 0;
  const items: AccountListItem[] = [];
  for (const { account, subaccounts } of balanced) {
    const currencies = reported.items.slice(at, at + subaccounts.length).map(converted);
    at += subaccounts.length;
    const unavailableCount = currencies.filter((c) => c.equivalent === null).length;
    const total =
      unavailableCount === currencies.length
        ? null
        : currencies.reduce(
            (sum, c) => (c.equivalent ? sum.plus(c.equivalent) : sum),
            Money.zero(deps.reportingCurrency),
          );
    const main = subaccounts[0]!.balance;
    const debt = main.negated();
    const liability = liabilities.get(account.id) ?? null;
    items.push({
      id: account.id,
      kind: account.kind,
      group: groupOf(account.kind),
      name: account.name,
      institution:
        account.institutionName !== null && account.institutionCountry !== null
          ? { name: account.institutionName, country: account.institutionCountry }
          : null,
      number:
        account.numberLast4 !== null
          ? { last4: account.numberLast4, masked: maskedNumber(account.numberLast4) }
          : null,
      status: account.status,
      closedOn: account.closedOn,
      source: account.source,
      favourite: account.favourite,
      hidden: account.hidden,
      includeInNetWorth: account.inNetWorth,
      state: accountState(account),
      updatedOn: subaccounts.reduce(
        (d, s) => (s.sub.balanceDate > d ? s.sub.balanceDate : d),
        subaccounts[0]!.sub.balanceDate,
      ),
      inProfileCurrency: {
        total,
        approximate: unavailableCount > 0 || currencies.some((c) => c.approximate),
        unavailableCount,
      },
      currencies,
      creditCard:
        account.kind === "credit-card"
          ? {
              creditLimit: liability?.creditLimit ?? null,
              gracePeriodDays: liability?.gracePeriodDays ?? null,
              debt,
              available: liability?.creditLimit ? availableCredit(liability.creditLimit, debt) : null,
            }
          : null,
      loan:
        account.kind === "loan"
          ? {
              annualRate: liability?.annualRate ?? null,
              monthlyPayment: liability?.monthlyPayment ?? null,
              rateVariable: liability?.rateVariable ?? false,
              debt,
              termsMissing: liability === null || termsMissing(liability),
            }
          : null,
    });
  }
  const last = page.at(-1);
  return {
    items,
    next: rows.length > query.limit && last ? { id: last.id } : null,
  };
}
