import type { ModuleDatabase } from "../../../platform/db/module-db.ts";
import type { AccountList } from "../../accounts/index.ts";
import { isIncluded } from "../application/index.ts";
import { budgetTx } from "./db/store.ts";

/** BUD-02@PoC FR 10 «Рахунки бюджету» for the other modules: which accounts of the space the budget counts. */
export interface BudgetAccounts {
  /** The ids of the space's accounts included in the budget — the owner's switch, else the default by kind. */
  includedAccountIds(householdId: string): Promise<readonly string[]>;
}

/**
 * The same rule as the budget's own figures (`isIncluded`: «Підсумок періоду», «Порівняння», «Можна витратити»), so
 * «Грошовий потік» (module cashflow) counts the same accounts (#682, item 3). `db` is the budget module's own database
 * (`ModuleDatabases.for("budget")`); `accounts` the space's accounts (module accounts).
 */
export function budgetAccounts(db: ModuleDatabase, accounts: AccountList): BudgetAccounts {
  return {
    async includedAccountIds(householdId) {
      const [all, choices] = await Promise.all([
        accounts.accounts(householdId),
        db.inHousehold(householdId, (q) => budgetTx(q).accountChoices(householdId)),
      ]);
      return all.filter((a) => isIncluded(a, choices)).map((a) => a.accountId);
    },
  };
}
