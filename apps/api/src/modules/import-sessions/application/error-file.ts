import type { StatementEvent } from "../../file-parsers/index.ts";
import { errorFileCsv, type ErrorFileLocale, type ErrorReason, type ErrorRow } from "../domain/index.ts";
import { fileRows, type ApplyBatchesTx } from "./apply.ts";
import { BatchNotFoundError, BatchStateErrorFor } from "./batches.ts";
import { parsePurpose, type SealedParse } from "./parse.ts";
import { readiness, type FilePlan, type FileReview } from "./review.ts";

/**
 * The error file of an import (IMP-14@PoC FR 1–3; plan row 52, the server part; decisions of the implementer in
 * docs/decisions/log/2026-12-01-imp14a-error-file.md). Read only, any number of times: for a file of an applied (or
 * rolled-back) batch, the rows that did not become a transaction because they cannot be written (`fileRows` issues:
 * the same rule the apply refuses a batch by, run over every row of the file, excluded or not) as a CSV. Built on
 * request from the file's sealed parse (encrypted with the space's key, as long-lived as the batch), never stored in
 * the clear. The statement's own figures (totals, headers, a carried-over balance) are no events and the bank's
 * «Невдала» rows are counted apart (IMP-01 FR 16), so none of them is here; a duplicate is no error.
 * A row's value goes only into the file's bytes, never into a log, an error or an audit entry.
 */

/** The one lookup the signed link needs: the batch a file of it belongs to (null — none in this space). */
export interface ErrorFileTx {
  batchOfFile(batchFileId: string): Promise<string | null>;
}

export interface ErrorFileOpen {
  /** Opens the parse's sealed rows (household `SpaceKeys.openBytes`). */
  readonly open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>;
}

/** The error rows of one file, from its events and plan. Pure. */
export function errorRowsOf(
  events: readonly StatementEvent[],
  plan: FilePlan,
  review: Pick<FileReview, "accountCurrency" | "checks">,
): ErrorRow[] {
  const byRow = new Map(events.map((e) => [e.row, e]));
  // Excluded rows are not skipped here: a row the person left out because it cannot be read is exactly what the file is for.
  const { issues } = fileRows(events, { ...plan, excluded: [] }, review);
  return issues.map((i) => {
    const e = byRow.get(i.row)!;
    const reason: ErrorReason =
      i.issue === "unreadable" && e.legs.length === 1 && e.date === null ? "date-unreadable" : i.issue;
    return {
      row: i.row,
      reason,
      date: e.date,
      amount: e.legs[0]?.amount ?? null,
      currency: e.legs[0]?.currency ?? e.currency,
      description: e.description,
      balance: e.balance,
    };
  });
}

/** The error rows of a file of the space's batch; `BatchNotFoundError` for a batch or file not of it, none or not applied. */
export async function errorRowsOfFile(
  tx: ApplyBatchesTx,
  io: ErrorFileOpen,
  batchId: string,
  batchFileId: string,
): Promise<ErrorRow[]> {
  const rows = await errorRowsOfApplied(tx, io, batchId, batchFileId);
  // FR 1: no error row — no file (one answer with an unknown file).
  if (rows.length === 0) throw new BatchNotFoundError();
  return rows;
}

/**
 * IMP-01@PoC FR 9, IMP-14@PoC FR 1: how many rows of an applied batch's file went into its error file (0 — no file, or a
 * file whose rows cannot be read any more). The history record carries it so the screen offers the file only when it exists.
 */
export async function errorRowCount(
  tx: ApplyBatchesTx,
  io: ErrorFileOpen,
  batchId: string,
  batchFileId: string,
): Promise<number> {
  try {
    return (await errorRowsOfApplied(tx, io, batchId, batchFileId)).length;
  } catch {
    // A parse that cannot be read (rotated or foreign key, corrupt seal, unreadable JSON) is «no error file» here, never
    // a failed page: the history carries the rollback. The error is dropped unread: no row value, no detail leaves.
    return 0;
  }
}

async function errorRowsOfApplied(
  tx: ApplyBatchesTx,
  io: ErrorFileOpen,
  batchId: string,
  batchFileId: string,
): Promise<ErrorRow[]> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const application = await tx.application(batchId);
  if (!application || application.inProgress) throw new BatchStateErrorFor(batch.state);
  const reviews = await tx.reviews(batchId);
  const review = reviews.find((r) => r.batchFileId === batchFileId);
  const parse = (await tx.parses(batchId)).find((p) => p.batchFileId === batchFileId);
  if (!review || !parse || parse.state !== "parsed" || !parse.rowsSealed) throw new BatchNotFoundError();
  const plan = readiness(reviews, await tx.decisions(batchId)).files.find((p) => p.fileId === batchFileId);
  if (!plan) throw new BatchNotFoundError();
  const plain = await io.open(parsePurpose(parse.batchFileId, parse.parseId), parse.rowsSealed);
  const sealed = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
  return errorRowsOf(sealed.events.events, plan, review);
}

/** The file's CSV bytes. */
export async function errorFileOf(
  tx: ApplyBatchesTx,
  io: ErrorFileOpen,
  batchId: string,
  batchFileId: string,
  locale: ErrorFileLocale,
): Promise<{ readonly bytes: Buffer; readonly rows: number }> {
  const rows = await errorRowsOfFile(tx, io, batchId, batchFileId);
  return { bytes: errorFileCsv(rows, { locale, batchId }), rows: rows.length };
}
