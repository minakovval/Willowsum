import { draftDeletionAt, draftWarns } from "../domain/index.ts";
import {
  BatchNotFoundError,
  type Batch,
  type BatchFile,
  type BatchHandOff,
  type BatchesDeps,
  type BatchesTx,
  type Handed,
} from "./batches.ts";

/**
 * The import draft of IMP-01@main-flows FR 9: the space's one unapplied, not closed statement batch, seen and opened by
 * the user who started it only. «Opened» is the last action of the batch (the daily cleanup counts its 30 days from
 * it); a banner names the deletion day for the last 3 days.
 */
export interface DraftView {
  readonly batch: Batch;
  readonly files: readonly BatchFile[];
  /** When the draft is deleted with its originals if it is not opened before. */
  readonly deleteAt: Date;
  /** The last 3 days: the banner says the day. */
  readonly warns: boolean;
}

/** The viewer's own draft; another user's is not shown, not even as an absence of room (null). */
async function ownDraft(tx: BatchesTx, viewerId: string): Promise<Batch | null> {
  const draft = await tx.draft();
  if (!draft || draft.createdBy !== viewerId) return null;
  // IMP-01@import FR 1: a restricted draft of someone who no longer sees restricted batches is not read either.
  return tx.findBatch(draft.id);
}

export async function viewDraft(
  deps: BatchesDeps,
  tx: BatchesTx,
  viewerId: string,
): Promise<DraftView | null> {
  const batch = await ownDraft(tx, viewerId);
  if (!batch) return null;
  return {
    batch,
    files: await tx.files(batch.id),
    deleteAt: draftDeletionAt(batch.lastActionAt),
    warns: draftWarns(batch.lastActionAt, deps.now()),
  };
}

export interface OpenedDraft {
  readonly view: DraftView;
  /** Hashes were given and one of the draft's files has it: «the same file again» (FR 9). */
  readonly matched: boolean;
}

/**
 * «Продовжити імпорт» and «the same file uploaded again» (FR 9): opens the viewer's draft — its last action is now, so
 * its 30 days start again. With file hashes it opens only when one of them is a file of the draft; otherwise the draft
 * is returned unchanged (`matched: false`). No draft of the viewer: BatchNotFoundError (another user's is none to them).
 */
export async function openDraft(
  deps: BatchesDeps,
  tx: BatchesTx,
  viewerId: string,
  sha256: readonly string[] | undefined,
): Promise<Handed<OpenedDraft>> {
  const found = await ownDraft(tx, viewerId);
  if (!found) throw new BatchNotFoundError();
  const locked = await tx.lockBatch(found.id);
  if (!locked || locked.createdBy !== viewerId) throw new BatchNotFoundError();
  const matched = sha256 !== undefined && sha256.length > 0 && (await tx.hasContent(locked.id, sha256));
  const opens = sha256 === undefined || sha256.length === 0 || matched;
  const handOffs: BatchHandOff[] = [];
  let batch = locked;
  if (opens) {
    batch = await tx.updateBatch(locked.id, locked.state, deps.now());
    const h: BatchHandOff = {
      entityId: batch.id,
      actorAccountId: viewerId,
      action: "update",
      changeId: deps.newId(),
      changes: [{ field: "opened", before: null, after: matched ? "same-file" : "resume" }],
    };
    await tx.enqueueHandOff(h);
    handOffs.push(h);
  }
  return {
    result: {
      view: {
        batch,
        files: await tx.files(batch.id),
        deleteAt: draftDeletionAt(batch.lastActionAt),
        warns: draftWarns(batch.lastActionAt, deps.now()),
      },
      matched,
    },
    handOffs,
  };
}
