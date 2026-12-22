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
