import type { PostingAccount } from "../src/modules/accounts/index.ts";
import type { RealModulesDatabase } from "./real-modules.ts";

/**
 * Writes an account a test's stub `AccountDirectory` gives to the API into module accounts' own tables, so the worker
 * as src/wiring.ts wires it (`workerQueues`, which reads the real accounts directory) sees the same account and its
 * subaccounts. Without the rows every `transactions.hand-off` job fails with «the transaction's subaccount is not in
 * the accounts directory» and is retried every 10 s, so a suite's worker loop runs all its passes (#1026).
 * Synthetic names only.
 */
export async function seedPostingAccount(
  owner: RealModulesDatabase["owner"],
  householdId: string,
  account: PostingAccount,
): Promise<void> {
  await owner.query(
    `INSERT INTO accounts.accounts (household_id, id, kind, name, institution_key, opened_on, status, closed_on)
     VALUES ($1, $2, $3, $4, $3, '2026-01-01', $5, $6)`,
    [
      householdId,
      account.accountId,
      account.kind,
      account.kind === "loan" ? "Автокредит" : "Картка",
      account.status,
      account.status === "closed" ? "2026-01-02" : null,
    ],
  );
  for (const [position, sub] of account.subaccounts.entries()) {
    await owner.query(
      `INSERT INTO accounts.subaccounts (household_id, id, account_id, currency, position, ledger_account_id, balance_date)
       VALUES ($1, $2, $3, $4, $5, $6, '2026-01-01')`,
      [householdId, sub.subaccountId, account.accountId, sub.currency, position, sub.ledgerAccountId],
    );
  }
}
