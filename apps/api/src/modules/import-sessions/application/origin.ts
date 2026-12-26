import { ORIGINAL_LIMITS, rowShowsEvent, wideSourceRow } from "../../file-parsers/index.ts";
import type { ImportOrigin } from "../../transactions/index.ts";
import { maskCells } from "../domain/index.ts";
import type { ReviewBatchesTx } from "./decisions.ts";
import { originalTarget, type OriginalService } from "./original.ts";
import type { ParseTx } from "./parse.ts";

/**
 * The origin of an imported operation (ENG-07@engine FR 6, AC7): the row of the file, its source cells and the version
 * of the rules that read it. No second copy of the cells is kept: the row is read again from the original (sealed at
 * rest), as the parse read it, and every cell leaves masked. Where there is no source the answer names why. Read only;
 * nothing of a cell goes to a log or an error.
 */

export const ORIGIN_UNAVAILABLE = [
  "manual",
  "not-recorded",
  "original-gone",
  "row-not-found",
  "row-unverified",
] as const;
export type OriginUnavailable = (typeof ORIGIN_UNAVAILABLE)[number];

export interface OriginRules {
  readonly engineVersion: string;
  readonly profileSetVersion: string | null;
  readonly recipe: { readonly id: string; readonly version: number | null } | null;
}

export interface OperationOrigin {
  readonly reason: OriginUnavailable | null;
  readonly batchId: string | null;
  readonly fileId: string | null;
  readonly row: number | null;
  /** The row's cells, masked, and the widest row's width (the page of the original shows ≤ 40 columns). */
  readonly cells: readonly string[] | null;
  readonly width: number | null;
  readonly rules: OriginRules | null;
}

/** What makes a column's role more than a guess from its cells. */
const NAMED: ReadonlySet<string> = new Set(["header-word", "recipe-rule", "debit-credit-columns"]);

export async function operationOrigin(
  deps: {
    /** Runs `work` in one transaction of the caller's space. */
    readonly read: <T>(work: (tx: ReviewBatchesTx & ParseTx) => Promise<T>) => Promise<T>;
    readonly open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>;
    readonly original: OriginalService;
  },
  householdId: string,
  operation: ImportOrigin,
): Promise<OperationOrigin> {
  const { batchId, fileId } = operation;
  // The number of the event in the reading; `row` is the file's.
  const event = operation.row;
  let row = event;
  const none = (reason: OriginUnavailable, rules: OriginRules | null = null): OperationOrigin => ({
    reason,
    batchId,
    fileId,
    row,
    cells: null,
    width: null,
    rules,
  });
  if (operation.source === "manual") return none("manual");
  if (batchId === null || fileId === null || row === null || event === null) return none("not-recorded");
  const found = await deps.read(async (tx) => {
    // Another member's batch that is not applied yet, or one being deleted: no source to show, never an error.
    if (!(await tx.findBatch(batchId))) return null;
    const file = (await tx.files(batchId)).find((f) => f.id === fileId);
    const parse = (await tx.parses(batchId, fileId)).find((p) => p.batchFileId === fileId);
    if (!file || parse?.state !== "parsed" || !parse.rowsSealed) return null;
    const rules: OriginRules = {
      engineVersion: parse.engineVersion ?? "",
      profileSetVersion: parse.profileSetVersion ?? null,
      recipe: parse.usedRecipeId
        ? { id: parse.usedRecipeId, version: parse.usedRecipeVersion ?? null }
        : null,
    };
    // The wide format numbers an event for each account of a row (`wideRow`): back to the file's own row.
    const accounts = (await tx.reviews(batchId)).find((r) => r.batchFileId === fileId)?.checks.accounts;
    const wide = accounts?.source === "wide" ? accounts.accounts.length : null;
    return { rules, wide, target: file.fileId ? await originalTarget(tx, deps.open, batchId, fileId) : null };
  });
  if (!found) return none("not-recorded");
  const { rules, wide, target } = found;
  if (wide !== null) row = wideSourceRow(event, wide);
  const fileRow = row;
  if (!target) return none("original-gone", rules);
  const page = await deps.original.page(
    householdId,
    target.fileId,
    target.recipeId,
    target.reading,
    Math.ceil(fileRow / ORIGINAL_LIMITS.pageRows),
    { asParsed: target.asParsed },
  );
  if (!page) return none("original-gone", rules);
  // A rebuilt table's number is not the file's: it is given with no answer.
  if (page.rebuilt) row = null;
  const cells = page.rows.find((r) => r.row === fileRow)?.cells;
  if (!cells) return none("row-not-found", rules);
  if (!target.exact) {
    const read = target.events.events.find((e) => e.row === event);
    if (!read || !rowShowsEvent(cells, read.date, read.legs[0]?.amount ?? null))
      return none("row-unverified", rules);
  }
  const masked = maskCells(
    cells,
    target.analysis.columns.map((c) => ({
      column: c.column,
      role: c.role.chosen.value,
      header: c.header,
      named: c.role.evidence.some((e) => NAMED.has(e.code)),
    })),
  );
  // The column with the sheet's name is the reading's own (dropped unless the page cut it off already).
  const added = page.sheetColumn !== undefined && page.sheetColumn < masked.length;
  return {
    reason: null,
    batchId,
    fileId,
    row,
    cells: added ? masked.filter((_, i) => i !== page.sheetColumn) : masked,
    width: page.sheetColumn === undefined ? page.width : page.width - 1,
    rules,
  };
}
