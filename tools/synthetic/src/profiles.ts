import type { SyntheticRow } from "./define.ts";

/**
 * Named row counts per space over the modules' own generators. `full` is the production-shaped set of ARC-03@accounts
 * FR 6: 10 000 assets (accounts of kind asset in the journal, each with its account, owner and subaccount) and
 * 100 000 transactions, each with its journal entry and posting. Other tables keep their defaults.
 */
const ASSETS = 10_000;
const TRANSACTIONS = 100_000;

export const FULL_PROFILE: Readonly<Record<string, number>> = {
  "accounts.accounts": ASSETS,
  "accounts.account_owners": ASSETS,
  "accounts.subaccounts": ASSETS,
  "ledger.accounts": ASSETS,
  "ledger.entries": TRANSACTIONS,
  "ledger.postings": TRANSACTIONS,
  "transactions.transactions": TRANSACTIONS,
};

export const PROFILES: Readonly<Record<string, Readonly<Record<string, number>>>> = { full: FULL_PROFILE };

/** The currencies of the performance set (NFR-04@accounts AC 1: EUR, UAH and one more). */
export const PERF_CURRENCIES = ["EUR", "UAH", "USD"] as const;
/** The accounts that carry the transactions, the span of their dates in days and the number of counterparties. */
export const PERF_ACCOUNTS = 300;
export const PERF_DAYS = 1095;
export const PERF_COUNTERPARTIES = 500;
export const PERF_LAST_DAY = "2026-10-28";

/** Transaction n of the performance set: its account, currency, signed amount (a decimal string) and date. */
function perfTransaction(n: number, accounts = PERF_ACCOUNTS) {
  const account = n % accounts;
  const units = 1 + ((n * 7919) % 5000);
  const day = new Date(Date.parse(`${PERF_LAST_DAY}T00:00:00Z`) - ((n * 7) % PERF_DAYS) * 86_400_000);
  return {
    account,
    currency: PERF_CURRENCIES[account % PERF_CURRENCIES.length]!,
    income: n % 10 === 0,
    amount: `${units}.${String(n % 100).padStart(2, "0")}`,
    date: day.toISOString().slice(0, 10),
  };
}

/**
 * NFR-04@accounts AC 1 over the same generators' rows: spreads the full profile over three currencies, three years and
 * 300 accounts, and keeps the journal in step (posting n is the money of transaction n, the ledger account of
 * subaccount n is the one it names). Without it every transaction is EUR, on three accounts, in one month. Returns a
 * mapping of rows that must see them in the generator's order (tables by name, rows by number).
 */
export function spreadOverCurrencies(): (table: string, row: SyntheticRow) => SyntheticRow {
  const seen = new Map<string, number>();
  const subaccounts: SyntheticRow[] = [];
  // All of them for a small set; a multiple of the currencies, so that the other side has the same one.
  const used = () =>
    Math.min(PERF_ACCOUNTS, subaccounts.length - (subaccounts.length % PERF_CURRENCIES.length));
  const currencyOf = (i: number) => PERF_CURRENCIES[i % PERF_CURRENCIES.length]!;
  return (table, row) => {
    const n = seen.get(table) ?? 0;
    seen.set(table, n + 1);
    if (table === "accounts.subaccounts") {
      const next = { ...row, currency: currencyOf(n) };
      subaccounts.push(next);
      return next;
    }
    if (table === "ledger.accounts") {
      const sub = subaccounts[n]!;
      return {
        ...row,
        id: sub["ledger_account_id"]!,
        owner_id: sub["id"]!,
        currency: sub["currency"]!,
      };
    }
    if (table === "ledger.entries") return { ...row, operation_date: perfTransaction(n, used()).date };
    if (table === "ledger.postings") {
      const t = perfTransaction(n, used());
      const own = subaccounts[t.account]!["ledger_account_id"]!;
      // The other side: the next account of the same currency.
      const other = subaccounts[(t.account + PERF_CURRENCIES.length) % used()]!["ledger_account_id"]!;
      return {
        ...row,
        debit_account_id: t.income ? own : other,
        credit_account_id: t.income ? other : own,
        amount: t.amount,
        currency: t.currency,
      };
    }
    if (table === "transactions.transactions") {
      const t = perfTransaction(n, used());
      const sub = subaccounts[t.account]!;
      return {
        ...row,
        account_id: sub["account_id"]!,
        subaccount_id: sub["id"]!,
        amount: t.income ? t.amount : `-${t.amount}`,
        currency: t.currency,
        occurred_on: t.date,
        counterparty: `Синтетичний контрагент ${(n % PERF_COUNTERPARTIES) + 1}`,
        hidden: "false",
        split_mode: null,
        tag_ids: "{}",
        one_sided: null,
        one_sided_evidence: null,
      };
    }
    return row;
  };
}
