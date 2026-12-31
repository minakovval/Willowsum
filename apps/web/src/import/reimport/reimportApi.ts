import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../../auth/api.ts";
import type { Json } from "../api.ts";

/**
 * IMP-04@main-flows FR 3, FR 4 and IMP-18@main-flows FR 1 (G19 part 2): what the screen of the re-import of a table reads
 * and sends — the server's plan (`POST /v1/import/sheet-comparison`, read only), the merge of the new rows with the
 * bank's (`POST /v1/import/bank-merge-plan`, read only), the records «У Willowsum» and the one apply
 * (`POST /v1/import/sheet-decisions`, all or nothing). The screen does no money arithmetic.
 */
export type Comparison = Json<operations["planImportSheetComparison"]>;
export type ComparedRow = Comparison["rows"][number];
export type MissingRow = Comparison["missing"][number];
export type Take = NonNullable<ComparedRow["take"]>;
export type Field = NonNullable<ComparedRow["field"]>;
export type BooksTransaction = Json<operations["getTransaction"]>;

type DecisionBody = NonNullable<
  operations["applyImportSheetDecisions"]["requestBody"]
>["content"]["application/json"];
export type SheetDecision = DecisionBody["decisions"][number];

export interface Money {
  readonly amount: string;
  readonly currency: string;
}

/** One row of the table as the new file has it; the order and the numbers are the file's. */
export interface SheetRowInput {
  readonly row: number;
  readonly date: string;
  readonly amount: Money;
  readonly description: string | null;
  readonly category: string | null;
  /**
   * The id of `category` in the space, resolved by the caller (the screen shows the name). «Взяти» «Як у таблиці» sends it
   * as `categoryId` (IMP-04 AC6, the category «з файлу»); without it no category is sent.
   */
  readonly categoryId?: string | null;
  readonly parts?: readonly {
    readonly category: string | null;
    readonly categoryId?: string | null;
    readonly amount: Money;
  }[];
}

const bodyRows = (rows: readonly SheetRowInput[]) =>
  rows.map((r) => ({
    row: r.row,
    date: r.date,
    amount: { ...r.amount },
    description: r.description,
    category: r.category,
    ...(r.parts ? { parts: r.parts.map((p) => ({ category: p.category, amount: { ...p.amount } })) } : {}),
  }));

export const planComparison = (
  api: ApiClient,
  accountId: string,
  rows: readonly SheetRowInput[],
): Promise<Outcome<Comparison>> =>
  outcome(api.POST("/v1/import/sheet-comparison", { body: { accountId, rows: bodyRows(rows) } }));

/** The new rows of the table against the bank's: `auto` pairs are «зіллємо з випискою». */
export const planNewMerge = (
  api: ApiClient,
  accountId: string,
  rows: readonly SheetRowInput[],
): Promise<Outcome<Json<operations["planImportBankMerge"]>>> =>
  outcome(
    api.POST("/v1/import/bank-merge-plan", {
      body: {
        accountId,
        kind: "table",
        rows: rows.map((r) => ({ row: r.row, date: r.date, amount: { ...r.amount } })),
      },
    }),
  );

export const loadBooksTransaction = (api: ApiClient, id: string): Promise<Outcome<BooksTransaction>> =>
  outcome(api.GET("/v1/transactions/{transactionId}", { params: { path: { transactionId: id } } }));

/**
 * IMP-04@main-flows FR 3 (#1761 part 2): a parsed table file of a batch compared with its last import, as «Перевірка»
 * shows it and «Застосувати» applies it — the same groups and defaults as `planComparison`, with the file's own rows.
 */
export type TableComparison = Json<operations["getImportTableComparison"]>;

export const loadTableComparison = (
  api: ApiClient,
  batchId: string,
  fileId: string,
): Promise<Outcome<TableComparison>> =>
  outcome(
    api.GET("/v1/import/batches/{batchId}/files/{fileId}/comparison", {
      params: { path: { batchId, fileId } },
    }),
  );

/** The rows of the file as the comparison carries them, for `shownRows`. */
export const sheetRowsOf = (c: TableComparison): readonly SheetRowInput[] =>
  c.rows.map((r) => ({
    row: r.row,
    date: r.sheet.date,
    amount: { ...r.sheet.amount },
    description: r.sheet.description,
    category: r.sheet.category,
  }));

export const applyDecisions = (
  api: ApiClient,
  decisions: readonly SheetDecision[],
): Promise<Outcome<Json<operations["applyImportSheetDecisions"]>>> =>
  outcome(api.POST("/v1/import/sheet-decisions", { body: { decisions: [...decisions] } }));
