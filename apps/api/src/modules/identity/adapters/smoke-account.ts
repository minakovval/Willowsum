import type { HouseholdFreeDatabase } from "../../../platform/http/route.ts";
import type { AuditLog } from "../../audit/index.ts";
import { ensureSmokeAccount, type SmokeAccountResult } from "../application/index.ts";
import { argon2Hasher } from "./crypto.ts";
import { databaseSmokeAccountStore } from "./db/smoke-account.ts";

/** What the operator's command wires (`scripts/smoke-account.ts`); `db` is identity's own database. */
export function createSmokeAccounts(options: {
  readonly db: HouseholdFreeDatabase;
  readonly audit: Pick<AuditLog, "recordPlatform">;
  readonly now?: () => number;
}): {
  ensure(input: { email: string; password: string; displayName: string }): Promise<SmokeAccountResult>;
} {
  const deps = {
    store: databaseSmokeAccountStore(options.db),
    hasher: argon2Hasher(),
    now: options.now ?? Date.now,
    created: async (accountId: string) => {
      await options.audit.recordPlatform({
        actor: { kind: "system" },
        channel: "system",
        entity: { type: "identity.account", id: accountId },
        action: "create",
        changes: [{ field: "state", before: null, after: "confirmed", sensitive: false }],
      });
    },
  };
  return { ensure: (input) => ensureSmokeAccount(deps, input) };
}
