import type { ApiWiring } from "../src/api.ts";
import type { AuditLog } from "../src/modules/audit/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import type { RealModulesDatabase } from "./real-modules.ts";
import { testParts } from "./test-server.ts";

/**
 * The accounts, transactions and categories services over a real PostgreSQL with a fixed clock — what a test needs to
 * enter an account and a transaction through the real API (spreads into `testServer`'s wiring).
 */
export function accountsAndTransactions(
  db: RealModulesDatabase,
  audit: AuditLog,
  now: number,
): Pick<ApiWiring, "accounts" | "transactions" | "categories"> {
  const parts = testParts(db, { audit, now: () => now });
  return {
    accounts: parts.accounts(),
    transactions: parts.transactions({
      categories: parts.categoryDirectory,
      flags: { isEnabled: async () => true },
      rates: (requests) => parts.fxRates.rates(requests),
      duplicates: createDuplicateCheck(),
    }),
    categories: parts.categories(),
  };
}
