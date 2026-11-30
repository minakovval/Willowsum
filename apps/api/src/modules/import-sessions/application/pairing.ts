import type { StoredApplication } from "./applications.ts";
import {
  BatchNotFoundError,
  BatchStateErrorFor,
  type Batch,
  type BatchesDeps,
  type BatchHandOff,
  type Handed,
} from "./batches.ts";

/**
 * IMP-03@PoC FR 16, AC12: the pairing after the apply of a batch (module transfer-matching's `pairAfterImport`: the card
 * payments from an own account marked as transfers, then the one-sided transfers flagged) runs after the apply's write
 * has committed. Its failure never undoes the apply: it is recorded on the batch's stored apply (`pairingFailedAt`),
 * written to the audit log, and the step «Результат» offers «Шукати пари знову» for that batch, which runs the same
 * pairing again (`rerunPairing`). The proposals themselves are read anew on every read of «Пари» and of the result.
 */

/** The audit field of the pairing's outcome on the batch: `failed`, then `done` once it was run again and succeeded. */
export const PAIRING_FIELD = "pairing";

export interface PairingTx {
  lockBatch(batchId: string): Promise<Batch | null>;
  application(batchId: string): Promise<StoredApplication | null>;
  /** The time the last pairing of the batch's finished apply failed; null — it succeeded. */
  recordPairing(batchId: string, failedAt: Date | null): Promise<void>;
  enqueueHandOff(handOff: BatchHandOff): Promise<void>;
}

export interface PairingPorts {
  /** This module's transaction bound to the caller's space. */
  readonly run: <T>(work: (tx: PairingTx) => Promise<T>) => Promise<T>;
  /** Module transfer-matching's `CardPaymentTransfers.pairAfterImport` for the batch; rejects on a failure. */
  readonly pair: () => Promise<unknown>;
  /** A failure's class for the log (never a value). */
  readonly failed?: (error: unknown) => void;
  /**
   * The apply's own pairing: a failure to record the outcome (this module's transaction) is given here instead of thrown,
   * so the apply's answer stands. Absent («Шукати пари знову») — it is thrown.
   */
  readonly unrecorded?: (error: unknown) => void;
}

/**
 * Runs the pairing and records its outcome on the batch's finished apply: a failure — `pairingFailedAt` now and an audit
 * entry (`pairing`: → `failed`); a success after a recorded failure — cleared, with an audit entry (`failed` → `done`).
 * A batch no longer applied (rolled back meanwhile) or not of the space — nothing recorded. Whether it failed.
 * The marks and flags made before a failure stay; the pairing is idempotent, so the search again makes none twice.
 */
export async function pairAndRecord(
  deps: BatchesDeps,
  ports: PairingPorts,
  actorId: string,
  batchId: string,
): Promise<Handed<{ readonly failed: boolean }>> {
  let failed = false;
  try {
    await ports.pair();
  } catch (error) {
    failed = true;
    ports.failed?.(error);
  }
  const record = () => recordOutcome(deps, ports, actorId, batchId, failed);
  if (!ports.unrecorded) return record();
  try {
    return await record();
  } catch (error) {
    ports.unrecorded(error);
    return { result: { failed }, handOffs: [] };
  }
}

function recordOutcome(
  deps: BatchesDeps,
  ports: PairingPorts,
  actorId: string,
  batchId: string,
  failed: boolean,
): Promise<Handed<{ readonly failed: boolean }>> {
  return ports.run(async (tx) => {
    const batch = await tx.lockBatch(batchId);
    const application = batch ? await tx.application(batchId) : null;
    if (!batch || batch.state !== "applied" || !application || application.inProgress)
      return { result: { failed }, handOffs: [] };
    const before = application.pairingFailedAt ? "failed" : null;
    if (!failed && before === null) return { result: { failed }, handOffs: [] };
    await tx.recordPairing(batchId, failed ? deps.now() : null);
    const handOff: BatchHandOff = {
      entityId: batchId,
      actorAccountId: actorId,
      action: "update",
      changeId: deps.newId(),
      changes: [{ field: PAIRING_FIELD, before, after: failed ? "failed" : "done" }],
    };
    await tx.enqueueHandOff(handOff);
    return { result: { failed }, handOffs: [handOff] };
  });
}

/**
 * «Шукати пари знову» on the step «Результат» (FR 16, AC12): the pairing of the batch's apply is run again. Only a batch
 * of the space (else `BatchNotFoundError`) that is «застосовано» with its apply finished (else `BatchStateErrorFor`: not
 * applied, applying, rolled back). Idempotent: the marks and flags of an earlier run are not made twice.
 */
export async function rerunPairing(
  deps: BatchesDeps,
  ports: PairingPorts,
  actorId: string,
  batchId: string,
): Promise<Handed<{ readonly failed: boolean }>> {
  await ports.run(async (tx) => {
    const batch = await tx.lockBatch(batchId);
    if (!batch) throw new BatchNotFoundError();
    const application = await tx.application(batchId);
    if (batch.state !== "applied" || !application || application.inProgress)
      throw new BatchStateErrorFor(batch.state);
  });
  return pairAndRecord(deps, ports, actorId, batchId);
}
