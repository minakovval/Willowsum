import { z } from "zod";
import { defineEvent } from "../../platform/events/define.ts";

/**
 * «Рахунки, з яких складається net worth, змінились» (ARC-10@accounts FR 2): written to the accounts outbox in the
 * transaction of any change of what counts in net worth or of its grouping — «Враховувати в net worth», closing and
 * reopening, a merge, a currency added, moved or removed, the kind. Module reports marks the space's snapshots stale.
 * An identifier only: no amounts, names or other text.
 */
export const netWorthAccountsChanged = defineEvent({
  name: "accounts.net-worth-changed",
  version: 1,
  schema: z.strictObject({ accountId: z.uuid() }),
});
