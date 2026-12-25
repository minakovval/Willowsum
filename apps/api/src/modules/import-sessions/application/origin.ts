import { ORIGINAL_LIMITS } from "../../file-parsers/index.ts";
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

export const ORIGIN_UNAVAILABLE = ["manual", "not-recorded", "original-gone", "row-not-found"] as const;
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
  const { batchId, fileId, row } = operation;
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
  if (batchId === null || fileId === null || row === null) return none("not-recorded");
  const found = await deps.read(async (tx) => {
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
    return { rules, target: file.fileId ? await originalTarget(tx, deps.open, batchId, fileId) : null };
  });
  if (!found) return none("not-recorded");
  const { rules, target } = found;
  if (!target) return none("original-gone", rules);
  const page = await deps.original.page(
    householdId,
    target.fileId,
    target.recipeId,
    target.reading,
    Math.ceil(row / ORIGINAL_LIMITS.pageRows),
    { asParsed: true },
  );
  if (!page) return none("original-gone", rules);
  const cells = page.rows.find((r) => r.row === row)?.cells;
  if (!cells) return none("row-not-found", rules);
  const account = target.analysis?.columns.find((c) => c.role.chosen.value === "account")?.column;
  return {
    reason: null,
    batchId,
    fileId,
    row,
    cells: maskCells(cells, account === undefined ? undefined : account - 1),
    width: page.width,
    rules,
  };
}
