import { fileMayLeave, stateAfterFileLeft } from "../domain/index.ts";
import {
  BatchNotFoundError,
  BatchStateErrorFor,
  type Batch,
  type BatchesDeps,
  type BatchHandOff,
  type Handed,
  type Originals,
} from "./batches.ts";
import { dropIntoFile } from "./decisions.ts";
import { stateOfParses, type ParseBatchesTx } from "./parse.ts";

/**
 * «Прибрати файл» (IMP-01@main-flows FR 10): one file leaves its batch before the apply. Under the batch's lock the row
 * goes with its parse, checks and decisions (ON DELETE CASCADE); the other files keep theirs. The batch-wide decisions go
 * only when the removed file had been read: they were taken over its rows too. No other file's stored checks name a file
 * of the same batch (history gaps and previous accounts come from applied batches; duplicates between files of a batch
 * are computed on each read and at the apply). The original goes after the transaction. Audit: states and counts, never
 * the file's name.
 */
export async function removeImportFile(
  deps: BatchesDeps,
  run: <T>(work: (tx: ParseBatchesTx) => Promise<T>) => Promise<T>,
  originals: Originals,
  caller: { readonly actorId: string; readonly householdId: string },
  batchId: string,
  batchFileId: string,
): Promise<Handed<Batch>> {
  const handOffs: BatchHandOff[] = [];
  const removed = await run(async (tx) => {
    const batch = await tx.lockBatch(batchId);
    if (!batch) throw new BatchNotFoundError();
    if (!fileMayLeave(batch.state)) throw new BatchStateErrorFor(batch.state);
    const files = await tx.files(batchId);
    const file = files.find((f) => f.id === batchFileId);
    if (!file) throw new BatchNotFoundError();
    const read = (await tx.parses(batchId, batchFileId)).some(
      (p) => p.batchFileId === batchFileId && p.state === "parsed",
    );
    if (read) await tx.dropDecisions(batchId, batchFileId);
    // IMP-08@main-flows FR 21: a file put into the removed one has nowhere to go — it is asked (and proposed) again.
    const orphaned = (await tx.decisions(batchId)).flatMap((d) =>
      d.decision.kind === "file-account" && d.decision.intoFile === batchFileId ? [d.decision.fileId] : [],
    );
    await dropIntoFile(tx, batchId, orphaned);
    await tx.removeFile(batchId, batchFileId);
    const rest = files.filter((f) => f.id !== batchFileId);
    const left = rest.filter((f) => f.fileId !== null).length;
    // A refused row leaving a batch of refused rows only closes nothing while others stay: they can still be removed.
    const next =
      file.fileId === null && left === 0 && rest.length > 0
        ? batch.state
        : stateAfterFileLeft(batch.state, left, await stateOfParses(tx, batchId));
    const updated = await tx.updateBatch(batchId, next, deps.now());
    const h: BatchHandOff = {
      entityId: batchId,
      actorAccountId: caller.actorId,
      action: "update",
      changeId: deps.newId(),
      changes: [
        { field: "state", before: batch.state, after: updated.state },
        { field: "files", before: String(files.length), after: String(rest.length) },
        { field: "files.removed", before: null, after: "1" },
      ],
    };
    await tx.enqueueHandOff(h);
    handOffs.push(h);
    return { batch: updated, fileId: file.fileId };
  });
  if (removed.fileId) await originals.remove(caller.householdId, removed.fileId, caller.actorId);
  return { result: removed.batch, handOffs };
}
