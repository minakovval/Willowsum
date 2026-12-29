/**
 * ENG-08@engine FR 16: a space switched off the new engine while a batch is not applied. What that engine read can be
 * neither shown nor answered, so nothing more is saved on it or written from it: the person reads those files again
 * (the named POST /parse, now the old engine) or cancels the import. An applied or cancelled batch is left as it is.
 */
import type { BatchState } from "../domain/index.ts";
import { BatchStateErrorFor } from "./batches.ts";
import { ownSkipped, type Decided, type FileReview } from "./review.ts";

/** The one machine-readable reason: the readiness, the apply's and the decisions' `issue`, the answers' `issue`. */
export const READ_AGAIN = "read-again";

export const READ_AGAIN_MESSAGE = {
  uk: "Прочитайте файл ще раз",
  en: "Read the file again",
} as const;

/** The answers' refusal: a `BatchStateErrorFor` to every caller, told apart by the route for its `issue`. */
export class ReadAgainRequired extends BatchStateErrorFor {}

const NOT_APPLIED: ReadonlySet<BatchState> = new Set(["processing", "parsed", "needs-review", "failed"]);

/** What is asked of the transaction, named here: `parse.ts` and `decisions.ts` depend on this file. */
interface ReadingsTx {
  files(batchId: string): Promise<readonly { readonly id: string; readonly fileId: string | null }[]>;
  reviews(batchId: string): Promise<readonly FileReview[]>;
  parses(batchId: string): Promise<readonly { readonly batchFileId: string; readonly state: string }[]>;
  decisions(batchId: string): Promise<readonly Pick<Decided, "slot" | "decision">[]>;
}

/**
 * The batch's files to read again: not applied, neither removed nor skipped, read by the new engine while the space is
 * no longer on it. `engineOn` is asked only for a batch that holds such a reading, so no other batch depends on the
 * flag's state; absent — the engine is off.
 */
export async function filesToReadAgain(
  tx: ReadingsTx,
  batch: { readonly id: string; readonly state: BatchState },
  engineOn: (() => Promise<boolean>) | undefined,
  /** Also the skipped files of that engine: they are still its readings. */
  skipped?: "with-skipped",
): Promise<ReadonlySet<string>> {
  if (!NOT_APPLIED.has(batch.state)) return new Set();
  const byEngine = (await tx.reviews(batch.id)).filter((r) => r.checks.engine);
  if (byEngine.length === 0) return new Set();
  const parsed = new Set(
    (await tx.parses(batch.id)).flatMap((p) => (p.state === "parsed" ? [p.batchFileId] : [])),
  );
  const present = new Set((await tx.files(batch.id)).flatMap((f) => (f.fileId === null ? [] : [f.id])));
  const at = new Map((await tx.decisions(batch.id)).map((d) => [d.slot, d.decision]));
  const stale = byEngine.filter(
    (r) =>
      parsed.has(r.batchFileId) &&
      present.has(r.batchFileId) &&
      (skipped !== undefined || !ownSkipped(r, at)),
  );
  if (stale.length === 0 || (await engineOn?.())) return new Set();
  return new Set(stale.map((r) => r.batchFileId));
}
