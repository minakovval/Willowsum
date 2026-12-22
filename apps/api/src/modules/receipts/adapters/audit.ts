import type { AuditLog } from "../../audit/index.ts";
import type { ReceiptsAudit } from "../application/index.ts";

/** The receipts' entries in the space's own log (П-10): who, when, each field before and after. */
export function receiptsAudit(audit: Pick<AuditLog, "record">): ReceiptsAudit {
  return {
    async changed(householdId, accountId, receiptId, action, before, after) {
      await audit.record(householdId, {
        actor: accountId === null ? { kind: "system" } : { kind: "user", id: accountId },
        channel: accountId === null ? "system" : "web",
        entity: { type: "receipts.receipt", id: receiptId },
        action,
        changes: Object.keys(after).map((field) => ({
          field,
          before: before?.[field] ?? null,
          after: after[field] ?? null,
          sensitive: false,
        })),
      });
    },
  };
}
