import { z } from "zod";
import { defineEvent } from "../../platform/events/define.ts";

/**
 * «Нова транзакція» (BUD-14@PoC FR 8): written to the transactions outbox in the transaction of a create. Module
 * categorization runs the space's category rules on it (wave 2 row 23). The identifier only: no texts, no amount.
 */
export const transactionCreated = defineEvent({
  name: "transactions.created",
  version: 1,
  schema: z.strictObject({
    transactionId: z.uuid(),
    /**
     * BUD-01@main-flows FR 4 (G6 part 2): the category of the space the user's own file names for an imported row — module
     * categorization sets it with the source «з файлу». Additive: absent in an event written before it, and for any row
     * without such a category.
     */
    fileCategoryId: z.uuid().optional(),
  }),
});

export type TransactionCreated = z.infer<typeof transactionCreated.schema>;

/**
 * «Злито з імпортом» (IMP-04@PoC FR 5; #658): an import batch's row merged with a manual transaction — the bank's
 * transaction (`transactionId`) stays, the manual one (`duplicateId`) is merged into it. Written to the outbox in the
 * transaction of the apply's write, and of the user's «Об'єднати» of a manual and an imported transaction (FIN-03@PoC
 * FR 11, FR 17), or of the bank's «Очікує» one into its «Проведена» (FR 24; `duplicateId` is then the pending one).
 * Module categorization carries the duplicate's category to the bank's transaction
 * (FR 5: «ручна транзакція зберігає категорію»). Identifiers only.
 */
export const transactionImportMerged = defineEvent({
  name: "transactions.import-merged",
  version: 1,
  schema: z.strictObject({
    transactionId: z.uuid(),
    duplicateId: z.uuid(),
    actorAccountId: z.uuid(),
    /**
     * FIN-03@PoC FR 11 (owner, 2026-11-28): the manual one's row version the merge wrote. With
     * `transactions.import-unmerged` it orders the merges and unmerges of a pair whatever order their jobs run in.
     * Absent in an event written before it (additive): such a carry applies only if nothing of the pair was seen yet.
     */
    mergeVersion: z.number().int().min(1).optional(),
    /**
     * FIN-03@accounts FR 44: set when the duplicate moves from the bank's earlier row (`supersededId`) to its completed
     * one (`transactionId`): the category and what «Роз'єднати» takes off come from the earlier row. Additive.
     */
    supersededId: z.uuid().optional(),
  }),
});

export type TransactionImportMerged = z.infer<typeof transactionImportMerged.schema>;

/**
 * «Роз'єднати» of a manual transaction (`duplicateId`) merged into the bank's (`transactionId`) — FIN-03@PoC FR 11, edge
 * case 4 (owner, 2026-11-28, question 1 — a); also of any imported one merged into the bank's (the «Очікує» one, FR 24;
 * nothing carried — nothing is taken off). Written
 * to the outbox in the transaction of the unmerge. Module categorization takes the category the bank's transaction took
 * from the duplicate at the merge off it again, unless it changed since. `mergeVersion` — the duplicate's row version
 * the unmerge wrote. Identifiers only.
 */
export const transactionImportUnmerged = defineEvent({
  name: "transactions.import-unmerged",
  version: 1,
  schema: z.strictObject({
    transactionId: z.uuid(),
    duplicateId: z.uuid(),
    actorAccountId: z.uuid(),
    mergeVersion: z.number().int().min(1),
  }),
});

export type TransactionImportUnmerged = z.infer<typeof transactionImportUnmerged.schema>;

/**
 * ARC-10@accounts FR 2, #2212: a change of a transaction that writes nothing to the journal but moves which
 * transactions are proposed as a transfer («Не пара», one-sided, split, hide, show) — and with it the accrued loan
 * interest. Also «Відмінити» of a bulk «Не пара» (the pair is proposed again). Written to the outbox in the transaction of the change. Nothing but the space the event row carries.
 */
export const transactionPairingChanged = defineEvent({
  name: "transactions.pairing-changed",
  version: 1,
  schema: z.strictObject({}),
});
