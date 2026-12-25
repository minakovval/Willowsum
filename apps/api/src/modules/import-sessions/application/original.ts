import type { OriginalPage, ReadOptions, TableWindow, TableWindowRequest } from "../../file-parsers/index.ts";
import { maskNumbers } from "../domain/index.ts";
import { BatchNotFoundError, BatchStateErrorFor } from "./batches.ts";
import type { ReviewBatchesTx } from "./decisions.ts";
import { parsePurpose, type ParseTx, type SealedParse } from "./parse.ts";

/**
 * The original of a parsed file for the wizard's pane (IMP-08@PoC FR 4, AC2, AC15): a page of its lines as text cells,
 * read in the isolated parse worker from the stored original with the encoding and delimiter the parse chose. Read
 * only. The file's bytes never go to the client — only the cells of one page (≤ 50 rows, ≤ 40 columns, ≤ 120
 * characters a cell), and an IBAN or a card number in a cell keeps its last 4 characters (IMP-05 business rule, as in
 * the review's analysis). Nothing of a cell goes to a log or an error.
 */

/** What reads a page of the original: file-storage's bytes and the parse worker (wired in main.ts). */
export interface OriginalService {
  /** A page of the original of `fileId` (null — the original is gone); `recipeId` — the recipe the parse used. */
  page(
    householdId: string,
    fileId: string,
    recipeId: string | null,
    reading: ReadOptions,
    page: number,
    /** `asParsed`: the text the parse read — a corrected error file's statement, not the file as uploaded. */
    options?: { readonly asParsed: boolean },
  ): Promise<OriginalPage | null>;
  /**
   * IMP-09 FR 2: a window of the raw table of a stored workbook (null — the original is gone, the file is not a
   * workbook or the sheet is unknown).
   */
  table(householdId: string, fileId: string, request: TableWindowRequest): Promise<TableWindow | null>;
}

/** Where the original is and how the parse read it. 404 for a file not of the batch, 409 for an unparsed one. */
export async function originalTarget(
  tx: ReviewBatchesTx & ParseTx,
  open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>,
  batchId: string,
  batchFileId: string,
): Promise<{
  readonly fileId: string;
  readonly recipeId: string | null;
  readonly reading: ReadOptions;
  readonly analysis: SealedParse["analysis"];
}> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const file = (await tx.files(batchId)).find((f) => f.id === batchFileId);
  const parse = (await tx.parses(batchId, batchFileId)).find((p) => p.batchFileId === batchFileId);
  if (!file?.fileId || !parse) throw new BatchNotFoundError();
  if (parse.state !== "parsed" || !parse.rowsSealed) throw new BatchStateErrorFor(batch.state);
  const plain = await open(parsePurpose(parse.batchFileId, parse.parseId), parse.rowsSealed);
  const { reading, analysis } = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
  return {
    analysis,
    fileId: file.fileId,
    recipeId: parse.usedRecipeId,
    reading: {
      ...(reading?.encoding ? { encoding: reading.encoding.chosen.encoding } : {}),
      ...(reading?.delimiter ? { delimiter: reading.delimiter.chosen.delimiter } : {}),
    },
  };
}

/** The page with every cell masked. Pure. */
export function maskedOriginal(page: OriginalPage): OriginalPage {
  return {
    ...page,
    rows: page.rows.map((r) => ({ row: r.row, cells: r.cells.map((c) => maskNumbers(c) ?? c) })),
  };
}

/** The window with every cell masked as the original's page is (an IBAN or a card number keeps its last 4). Pure. */
export function maskedTable(window: TableWindow): TableWindow {
  return {
    ...window,
    rows: window.rows.map((r) => ({ row: r.row, cells: r.cells.map((c) => maskNumbers(c) ?? c) })),
  };
}
