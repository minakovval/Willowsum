import { z } from "zod";
import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { defineJob, enqueueJob } from "../../../../platform/queue/index.ts";
import {
  HAND_OFF_ACTIONS,
  handOffKey,
  type TagAudit,
  type TransactionHandOff,
} from "../../application/index.ts";

const value = z.string().max(1000).nullable();

/** The payload of `transactions.hand-off` (application/hand-off.ts `TransactionHandOff`), checked when enqueued and run. */
const handOffSchema = z.strictObject({
  transactionId: z.uuid(),
  // Null — the system: the tags of a category rule on a new transaction (BUD-14 FR 8).
  actorAccountId: z.uuid().nullable(),
  action: z.enum(HAND_OFF_ACTIONS),
  version: z.number().int().min(1),
  transferId: z.uuid().optional(),
  grouped: z.boolean().optional(),
  audit: z
    .array(
      z.strictObject({
        field: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.]{0,62}$/),
        before: value,
        after: value,
        sensitive: z.boolean(),
      }),
    )
    // The form's fields, «прихована», and a split's mode and parts (up to 60 shares of «На кілька місяців»).
    .max(100),
}) satisfies z.ZodType<TransactionHandOff>;

/**
 * ARC-04 FR 2, FR 3: the hand-off of a transactions change to the journal and the audit log, in the transactions queue
 * (the schema's `jobs`, migrations/0003_queue.sql). Light; the worker retries it up to 8 times, then it is
 * dead-lettered with an «error» log event (ADR-0014) and put back daily (`transactions.hand-off-recovery`).
 */
export const HAND_OFF_JOB = defineJob({
  name: "transactions.hand-off",
  schema: handOffSchema,
  // NFR-04: the rows of an import are posted together (adapters/queue/hand-off.ts).
  batch: 25,
});

/** Enqueues the hand-off in the caller's transactions transaction; the same change twice is one job. */
export async function enqueueHandOff(q: HouseholdQueryRunner, handOff: TransactionHandOff): Promise<void> {
  // The schema checks the payload again here; the application's type is readonly, the schema's output is not.
  await enqueueJob(q, HAND_OFF_JOB, handOffKey(handOff), handOff as z.infer<typeof handOffSchema>);
}

/** The payload of `transactions.tag-audit` (application/attributes.ts `TagAudit`): the tag's name is masked already. */
const tagAuditSchema = z.strictObject({
  tagId: z.uuid(),
  actorAccountId: z.uuid(),
  action: z.enum(["create", "update", "delete"]),
  key: z.string().max(200),
  changes: z
    .array(
      z.strictObject({
        field: z.enum(["name", "mergedInto", "transactions"]),
        before: z.string().max(100).nullable(),
        after: z.string().max(100).nullable(),
        sensitive: z.boolean(),
      }),
    )
    .max(3),
}) satisfies z.ZodType<TagAudit>;

/**
 * ARC-04 FR 2, FR 3 (BUD-13@PoC FR 2): the audit entry of a tag renamed, merged or deleted, in the transactions queue;
 * retried, dead-lettered and put back daily like the hand-off (`transactions.hand-off-recovery`).
 */
export const TAG_AUDIT_JOB = defineJob({ name: "transactions.tag-audit", schema: tagAuditSchema });

export async function enqueueTagAudit(q: HouseholdQueryRunner, entry: TagAudit): Promise<void> {
  await enqueueJob(q, TAG_AUDIT_JOB, entry.key, entry as z.infer<typeof tagAuditSchema>);
}

/** The payload of `transactions.erase-deleted`: the deleted transaction and the version its kept copy has. */
const eraseDeletedSchema = z.strictObject({
  transactionId: z.uuid(),
  version: z.number().int().min(1),
});

/**
 * DS-03@PoC AC10 (migrations/0020_deleted_transactions.sql): the copy of a deleted transaction kept for «Відмінити» is
 * erased when the toast's window ends — the job runs not before `restorable_until`. Light; retried, dead-lettered and
 * put back daily like the hand-off (`transactions.hand-off-recovery`), which also erases any copy past its window.
 */
export const ERASE_DELETED_JOB = defineJob({
  name: "transactions.erase-deleted",
  schema: eraseDeletedSchema,
});

/** Enqueues the erasure of one kept copy in the caller's transactions transaction; the same copy twice is one job. */
export async function enqueueEraseDeleted(
  q: HouseholdQueryRunner,
  copy: { readonly transactionId: string; readonly version: number; readonly restorableUntil: Date },
): Promise<void> {
  await enqueueJob(
    q,
    ERASE_DELETED_JOB,
    `erase-deleted:${copy.transactionId}:${copy.version}`,
    { transactionId: copy.transactionId, version: copy.version },
    { runAfter: copy.restorableUntil },
  );
}
