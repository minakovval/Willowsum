import { z } from "zod";
import { defineEvent } from "../../platform/events/define.ts";

/**
 * ARC-10@accounts FR 2, #2212: the terms of a liability changed (a loan's annual rate moves its accrued interest, and no
 * journal entry says so). Written to the outbox in the transaction of the change. Nothing but the space the event row
 * carries: no rate, no amount, no identifier.
 */
export const liabilityTermsChanged = defineEvent({
  name: "liabilities.terms-changed",
  version: 1,
  schema: z.strictObject({}),
});
