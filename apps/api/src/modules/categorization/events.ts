import { z } from "zod";
import { defineEvent } from "../../platform/events/define.ts";

/**
 * «Категорії транзакцій змінились» (ARC-10@accounts FR 2, #2212): written to the categorization outbox in the
 * transaction of any write of a transaction's category — a loan payment's interest is told by its category, so the
 * space's net-worth snapshots are stale. Nothing but the space the event row carries.
 */
export const categoriesChanged = defineEvent({
  name: "categorization.categories-changed",
  version: 1,
  schema: z.strictObject({}),
});
