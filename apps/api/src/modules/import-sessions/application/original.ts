import type {
  OriginalPage,
  ReadOptions,
  StatementAnalysis,
  TableWindow,
  TableWindowRequest,
} from "../../file-parsers/index.ts";
import { maskCells, maskLabelled, type MaskColumn } from "../domain/index.ts";
import { BatchNotFoundError, BatchStateErrorFor } from "./batches.ts";
import type { ReviewBatchesTx } from "./decisions.ts";
import { chosenBy, parsePurpose, type ParseTx, type SealedParse } from "./parse.ts";

/**
 * The original of a parsed file for the wizard's pane (IMP-08@PoC FR 4, AC2, AC15): a page of its lines as text cells,
 * read in the isolated parse worker from the stored original with the encoding and delimiter the parse chose. Read
 * only. The file's bytes never go to the client — only the cells of one page (≤ 50 rows, ≤ 40 columns, ≤ 120
 * characters a cell), and an account or card number shows its last 4 characters (ENG-05 FR 6, `maskCells`: in one
 * cell or written over several, and in a column of accounts). Nothing of a cell goes to a log or an error.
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
  readonly events: SealedParse["events"];
  /** `reading` is what the parse applied; false — an older parse that kept none, so the row is not proven. */
  readonly exact: boolean;
  /** The parse read a corrected error file's statement; an older parse does not say, so its row is checked. */
  readonly asParsed: boolean;
  /** The columns of `analysis` are those of the file as uploaded: not of a corrected error file or an older parse. */
  readonly columnsOfUpload: boolean;
}> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const file = (await tx.files(batchId)).find((f) => f.id === batchFileId);
  const parse = (await tx.parses(batchId, batchFileId)).find((p) => p.batchFileId === batchFileId);
  if (!file?.fileId || !parse) throw new BatchNotFoundError();
  if (parse.state !== "parsed" || !parse.rowsSealed) throw new BatchStateErrorFor(batch.state);
  const plain = await open(parsePurpose(parse.batchFileId, parse.parseId), parse.rowsSealed);
  const sealed = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
  const { reading, analysis, events, readOptions } = sealed;
  const found = { analysis, events, fileId: file.fileId };
  // The options the parse applied, never the template's version of today.
  if (readOptions)
    return {
      ...found,
      exact: true,
      asParsed: sealed.corrected === true,
      columnsOfUpload: sealed.corrected !== true,
      recipeId: null,
      reading: readOptions,
    };
  return {
    ...found,
    exact: false,
    asParsed: true,
    columnsOfUpload: false,
    recipeId: parse.usedRecipeId,
    reading: chosenBy(reading),
  };
}

// Column evidence that names the role: the header or a recipe, not a guess from the cells.
const NAMED: ReadonlySet<string> = new Set(["header-word", "recipe-rule", "debit-credit-columns"]);

/** The analysis' columns as `maskCells` takes them. */
export const maskColumns = (columns: StatementAnalysis["columns"]): readonly MaskColumn[] =>
  columns.map((c) => ({
    column: c.column,
    role: c.role.chosen.value,
    header: c.header,
    named: c.role.evidence.some((e) => NAMED.has(e.code)),
  }));

/** What the parse knows of the shown sheet's columns. */
export type ColumnsRead = Pick<StatementAnalysis, "table" | "columns">;

/** A row's cells masked; the columns mean something only below the header (the preamble has its own layout). */
function masker(read: ColumnsRead | undefined, headerRow: number | null) {
  const columns = read ? maskColumns(read.columns) : [];
  // The preamble and the header have no columns: a number there is told by the label beside it.
  return (row: number, cells: readonly string[]) =>
    headerRow === null || row <= headerRow
      ? maskLabelled(cells, maskCells(cells))
      : maskCells(cells, columns);
}

/** The page with every cell masked; `read` — the parse's columns, where they are those of the page. Pure. */
export function maskedOriginal(page: OriginalPage, read?: ColumnsRead): OriginalPage {
  // `rebuilt` and `sheetColumn` are the origin's, not the pane's.
  const shown = { ...page };
  delete shown.rebuilt;
  delete shown.sheetColumn;
  const mask = masker(read, page.headerRow);
  return { ...shown, rows: page.rows.map((r) => ({ row: r.row, cells: mask(r.row, r.cells) })) };
}

/**
 * The window with every cell masked as the original's page is. Pure. The parse's columns are applied only to a workbook
 * of one sheet: of several, the window may show a sheet the parse did not read.
 */
export function maskedTable(window: TableWindow, read?: ColumnsRead): TableWindow {
  const own = window.sheets.length === 1 ? read : undefined;
  const mask = masker(own, own?.table.headerRow ?? null);
  return { ...window, rows: window.rows.map((r) => ({ row: r.row, cells: mask(r.row, r.cells) })) };
}
