import { z } from "zod";
import { defineEvent } from "../../platform/events/define.ts";

/**
 * «Пари повернень і холдів змінились» (ARC-10@accounts FR 2, #2212): written to the transfer-matching outbox in the
 * transaction of a confirmed or undone pair — a paired transaction leaves the proposed transfer pairs, which the
 * accrued loan interest waits on. Nothing but the space the event row carries.
 */
export const pairsChanged = defineEvent({
  name: "transfer-matching.pairs-changed",
  version: 1,
  schema: z.strictObject({}),
});
