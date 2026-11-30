import { randomUUID } from "node:crypto";
import type { ApiWiring } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import type { AuditLog } from "../src/modules/audit/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createTransactionsServices } from "../src/modules/transactions/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import type { RealModulesDatabase } from "./real-modules.ts";

/**
 * The accounts, transactions and categories services over a real PostgreSQL with a fixed clock — what a test needs to
 * enter an account and a transaction through the real API (spreads into `mountApi`'s wiring).
 */
export function accountsAndTransactions(
  db: RealModulesDatabase,
  audit: AuditLog,
  now: number,
): Pick<ApiWiring, "accounts" | "transactions" | "categories"> {
  const ledger = createLedger(db.databases.for("ledger"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => now });
  return {
    accounts: createAccountsServices({
      walletUsage: [],
      pendingPostings: [],
      ledger,
      liabilities: createLiabilities(db.databases.for("liabilities"), audit),
      keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
      fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => now }),
      audit,
      clock: { now: () => now },
      newId: randomUUID,
    }),
    transactions: createTransactionsServices({
      accounts: createAccountDirectory(db.databases.for("accounts")),
      ledger,
      totals: createListTotals({ rates: officialDatedRates(fx), now: () => now }),
      audit,
      clock: { now: () => now },
      newId: randomUUID,
      categories: createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID }),
      flags: { isEnabled: async () => true },
      rates: (requests) => fx.rates(requests),
      duplicates: createDuplicateCheck(),
    }),
    categories: createCategoriesServices({ audit, clock: { now: () => now }, newId: randomUUID, usage: [] }),
  };
}
