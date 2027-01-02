import { inSpace } from "./space.ts";
import { z } from "zod";
import { decodeCursor, encodeCursor, pageOf, pageQuery } from "../../../../platform/http/pagination.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute } from "../../../../platform/http/route.ts";
import { compareTableRows, planImport } from "../../../duplicate-matching/index.ts";
import { SIGN_BASES, TABLE_WINDOW_LIMITS } from "../../../file-parsers/index.ts";
import {
  BANK_STATUSES,
  CURRENCY_BASES,
  CURRENCY_PREVIEW_EXAMPLES,
  FILL_PREVIEW_EXAMPLES,
  previewFillAmount,
  duplicatePreviewOf,
  previewAccountCurrency,
  previewCurrencyChoice,
  fileReviewOf,
  leaveOutSummaryOf,
  maskedOriginal,
  maskedTable,
  originalTarget,
  GROUP_ACTIONS,
  REVIEW_ROW_FILTERS,
  REVIEW_ROW_STATES,
  reviewRowsOf,
  tableComparisonOf,
  ROW_ACTIONS,
  ROW_ISSUES,
  ROW_UNREAD,
  type DuplicatePreview,
  type ReviewRow,
  TYPED_FIELDS,
  pinEngine,
} from "../../application/index.ts";
import { applyTx, batchesTx } from "../db/store.ts";
import { previewSchema, reparseContext, reparseGuarded } from "./reparse-routes.ts";
import { engineFlagOf, guarded, owner, walletsOf } from "./routes.ts";
import { importSessionsServices } from "./services.ts";
import { opener } from "./opener.ts";

/**
 * The wizard's step «Перевірка розпізнавання» (IMP-08@PoC FR 5–7, FR 10, AC3–AC6, AC10; IMP-06@PoC FR 8, AC8; IMP-04@PoC
 * FR 1–6 before the apply; plan row 137, server part 1 of 2). Read only. The rows of a parsed file with their state, the
 * person's decision, the sign's basis and the readings a `reading` decision takes; the file's counts, its group «знак не
 * підтверджено» and the engine's decisions with alternatives and «чому так»; the rows the apply would not write as new
 * ones, with what they match. Paged by row (≤ 100 a page). The space is the session's: a batch or a file of another
 * space is «not found»; a scoped member sees no batch. An IBAN or a card number in a text of the file keeps its last 4
 * characters. Nothing of a row goes to a log or an error.
 */
const MODULE = "import-sessions";
const READ = { permission: "household.data.read", feature: "data.import" } as const;
const fileParams = z.object({ batchId: z.uuid(), fileId: z.uuid() });
const batchParams = z.object({ batchId: z.uuid() });
const rowCursor = z.object({ r: z.number().int().min(0) });
const extensible = { "x-extensible-enum": true } as const;

export const evidenceSchema = z.object({
  code: z.string().meta(extensible),
  column: z.number().int().optional(),
  row: z.number().int().optional(),
  count: z.number().int().optional(),
  of: z.number().int().optional(),
  word: z.string().optional(),
  example: z.string().optional(),
});

/** A typed field: the value in the row now and the one that was read (null: none was read). */
const typedViewSchema = z.object({
  field: z.enum(TYPED_FIELDS).meta(extensible),
  value: z.string(),
  original: z.string().nullable(),
});

const reviewRowSchema = z.object({
  row: z.number().int(),
  state: z.enum(REVIEW_ROW_STATES).meta(extensible),
  decision: z
    .object({
      action: z
        .enum([...new Set([...ROW_ACTIONS, ...GROUP_ACTIONS])] as [string, ...string[]])
        .meta(extensible),
      from: z.enum(["row", "group"]),
    })
    .nullable(),
  /** FR 6, AC6: a value the person changed (the sign flipped, a reading chosen). */
  changed: z.boolean(),
  /** FR 6, AC5: in the group «знак не підтверджено». */
  signUnconfirmed: z.boolean(),
  sign: z
    .object({
      basis: z.enum(SIGN_BASES).meta(extensible),
      confidence: z.number(),
      confirmed: z.boolean(),
    })
    .nullable(),
  /** FR 7, AC4: the cell, the readings a `reading` decision takes (its `value`), the chosen one and «чому так». */
  reading: z
    .object({
      cell: z.string(),
      readings: z.array(z.object({ decimal: z.enum([",", "."]), value: z.string() })),
      chosen: z.string().nullable(),
      evidence: z.array(evidenceSchema),
    })
    .nullable(),
  /** «помилка»: why the apply cannot write the row as it is (the apply's `IMPORT_ROWS_REFUSED` issue). */
  issue: z.enum(ROW_ISSUES).nullable().meta(extensible),
  /** #703: what more the issue says — `fee-basis`: the balances do not tell whether the amount includes the fee. */
  issueDetail: z.enum(["fee-basis"]).meta(extensible).nullable(),
  /** What an «unreadable» row misses. Its own field: `issueDetail` was published without the extensible mark. */
  unread: z.enum(ROW_UNREAD).meta(extensible).nullable(),
  /** FR 10, AC10: «В обробці» / «Невдала»; null until the parser reads the bank's status (IMP-01 FR 16). */
  bankStatus: z.enum(BANK_STATUSES).nullable(),
  /** IMP-02@import FR 10: the parser's flags of the row (`currency-withdrawn`, …); empty — none. */
  flags: z.array(z.string().meta(extensible)),
  /** IMP-02 FR 10: the two currencies of a row that disagree, codes; absent — none. */
  currencyMark: z.object({ text: z.string(), candidates: z.array(z.string()) }).optional(),
  /** ENG-06@engine FR 9: «≈ за курсом на <дата>» — the sum was calculated at this rate date from `original`. */
  byRate: z
    .object({
      rateDate: z.iso.date(),
      original: z.object({ amount: z.string(), currency: z.string().nullable() }),
    })
    .optional(),
  /** IMP-15 FR 7, AC8: «!» — the row's column is an account the person has not confirmed yet; its file cannot go on to «Перевірка». */
  accountPending: z.boolean(),
  /** IMP-15: the key of the row's account in a file with several accounts; null — the file's one account. */
  account: z.string().nullable(),
  /** IMP-15 FR 7: the file's row (from 1) of a row of the wide format, which `row` is the event's number of; null — `row` is the file's row. */
  fileRow: z.number().int().min(1).nullable(),
  /** IMP-05@main-flows FR 7: the fields a person typed into the row (`row-fields`); absent — none. */
  typed: z.array(typedViewSchema).optional(),
  /** IMP-05@main-flows: the row's amount was empty and is taken from this column (`fill-amount`); absent — it was not. */
  filled: z
    .object({ column: z.number().int(), header: z.string(), amount: z.string(), currency: z.string() })
    .optional(),
});

function presentRow(r: ReviewRow): z.input<typeof reviewRowSchema> {
  return {
    row: r.row,
    state: r.state,
    decision: r.decision ? { ...r.decision } : null,
    changed: r.changed,
    signUnconfirmed: r.signUnconfirmed,
    sign: r.sign ? { ...r.sign } : null,
    reading: r.reading
      ? {
          cell: r.reading.cell,
          readings: r.reading.readings.map((x) => ({ decimal: x.decimal, value: x.value })),
          chosen: r.reading.chosen,
          evidence: r.reading.evidence.map((e) => ({ ...e })),
        }
      : null,
    issue: r.issue,
    issueDetail: r.issueDetail === "fee-basis" ? r.issueDetail : null,
    unread: r.issueDetail === "fee-basis" ? null : r.issueDetail,
    bankStatus: r.bankStatus,
    flags: [...r.flags],
    ...(r.currencyMark
      ? { currencyMark: { text: r.currencyMark.text, candidates: [...r.currencyMark.candidates] } }
      : {}),
    accountPending: r.accountPending,
    account: r.account,
    fileRow: r.fileRow,
    ...(r.typed ? { typed: r.typed.map((t) => ({ ...t })) } : {}),
    ...(r.filled ? { filled: { ...r.filled } } : {}),
  };
}

export const listImportReviewRowsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/files/{fileId}/review/rows",
  operationId: "listImportReviewRows",
  summary:
    "The review of a parsed file's rows (IMP-08 FR 6, FR 7, FR 10): each row's state, the person's decision, whether its value was changed, its sign's basis and group, and the readings of an ambiguous amount with «чому так»; a page at a time in the order of the file; a file over 20 000 rows lists only the rows with a question (400 VALIDATION_FAILED on `filter` otherwise, IMP-19 AC1)",
  access: READ,
  list: true,
  request: {
    params: fileParams,
    query: pageQuery.extend({ filter: z.enum(REVIEW_ROW_FILTERS).optional() }),
  },
  problems: ["BATCH_STATE_CONFLICT"],
  response: { status: 200, description: "A page of the file's review rows", schema: pageOf(reviewRowSchema) },
  handler: async ({ params, query }, ctx) => {
    owner(ctx);
    const open = opener(ctx);
    const after = query.cursor ? decodeCursor(query.cursor, rowCursor).r : 0;
    const page = await guarded(() =>
      inSpace(ctx, (q) =>
        reviewRowsOf(batchesTx(q), open, params.batchId, params.fileId, {
          limit: query.limit,
          after,
          ...(query.filter ? { filter: query.filter } : {}),
        }),
      ),
    );
    return {
      items: page.rows.map(presentRow),
      nextCursor: page.more ? encodeCursor({ r: page.rows.at(-1)!.row }) : null,
    };
  },
});

export const hypothesisSchema = z.object({
  /** A role, a sign mode — or a date format `{ order, format }`, a number format `{ decimalSeparator, thousandsSeparator }`. */
  value: z.union([z.string(), z.record(z.string(), z.string())]),
  label: z.string(),
  score: z.number(),
  examples: z.array(z.object({ cell: z.string(), reads: z.string().nullable() })),
});
export const decisionSchema = z.object({
  chosen: hypothesisSchema,
  alternatives: z.array(hypothesisSchema),
  evidence: z.array(evidenceSchema),
  flags: z.array(z.string().meta(extensible)),
});
const guessSchema = z.object({ value: z.string(), score: z.number(), reason: z.string().optional() });
export const guessesSchema = z.object({ chosen: guessSchema, alternatives: z.array(guessSchema) }).nullable();
const stateCounts = Object.fromEntries(REVIEW_ROW_STATES.map((s) => [s, z.number().int()])) as Record<
  (typeof REVIEW_ROW_STATES)[number],
  z.ZodNumber
>;

const fileReviewSchema = z.object({
  counts: z.object({
    rows: z.number().int(),
    states: z.object(stateCounts),
    changed: z.number().int(),
    signUnconfirmed: z.number().int(),
  }),
  signGroup: z.object({
    rows: z.number().int(),
    action: z.enum(GROUP_ACTIONS).nullable().meta(extensible),
  }),
  analysis: z.object({
    table: z.object({
      headerRow: z.number().int().nullable(),
      dataRows: z.number().int(),
      evidence: z.array(evidenceSchema),
    }),
    columns: z.array(
      z.object({ column: z.number().int(), header: z.string().nullable(), role: decisionSchema }),
    ),
    dates: decisionSchema.nullable(),
    numbers: decisionSchema.nullable(),
    sign: decisionSchema.nullable(),
    currency: z.object({
      mode: z.enum(["column", "file", "unknown"]).meta(extensible),
      code: z.string().nullable(),
      evidence: z.array(evidenceSchema),
    }),
  }),
  encoding: guessesSchema,
  delimiter: guessesSchema,
});

export const getImportFileReviewRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/files/{fileId}/review",
  operationId: "getImportFileReview",
  summary:
    "The review of a parsed file (IMP-08 FR 5–7, AC3, AC5; IMP-06 FR 8, AC8): the counts of its rows by state, its group «знак не підтверджено» with the group's decision, and the engine's decisions (table, columns, dates, numbers, sign, currency, encoding, delimiter) with their alternatives, scores, examples and «чому так»",
  access: READ,
  request: { params: fileParams },
  problems: ["BATCH_STATE_CONFLICT"],
  response: {
    status: 200,
    description: "The file's review",
    schema: fileReviewSchema,
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const open = opener(ctx);
    const review = await guarded(() =>
      inSpace(ctx, (q) => fileReviewOf(batchesTx(q), open, params.batchId, params.fileId)),
    );
    // Plain data of the analysis (readonly arrays), checked against the schema on the way out.
    return structuredClone(review) as unknown as z.input<typeof fileReviewSchema>;
  },
});

const duplicateSchema = z.object({
  row: z.number().int(),
  /** FR 2: the row's occurrence among the file's rows with the same key. */
  occurrence: z.number().int(),
  /** IMP-04: «повтор у файлі», «дубль», «дубль — уже імпортовано», злиття з ручною, «Можливий дубль», «замінено». */
  kind: z
    .enum(["repeat", "duplicate", "already-imported", "merge", "possible-duplicate", "replace"])
    .meta(extensible),
  /** «з чим збіг»: the transactions it matches (none for «повтор у файлі»). */
  transactionIds: z.array(z.uuid()),
  /** `already-imported`: the applied batch of the same file. */
  batchId: z.uuid().nullable(),
  /** `duplicate`: the row is written and the manual transaction is merged into it (FR 5). */
  merge: z.boolean(),
  /** IMP-05@main-flows FR 12: the row is held and «імпортувати все одно» on it would write it. */
  importable: z.literal(true).optional(),
});

function presentDuplicate(
  o: DuplicatePreview & { readonly importable: boolean },
): z.input<typeof duplicateSchema> {
  const base = {
    row: o.row,
    occurrence: o.occurrence,
    kind: o.kind,
    batchId: null,
    merge: false,
    ...(o.importable && { importable: true as const }),
  };
  switch (o.kind) {
    case "repeat":
      return { ...base, transactionIds: [] };
    case "duplicate":
      return { ...base, transactionIds: [o.of], merge: o.merge === true };
    case "already-imported":
      return { ...base, transactionIds: [], batchId: o.batchId };
    case "merge":
      return { ...base, transactionIds: [o.with] };
    case "possible-duplicate":
      return { ...base, transactionIds: [...o.candidates] };
    case "replace":
      return { ...base, transactionIds: [o.replaces] };
  }
}

export const listImportDuplicatePreviewRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/files/{fileId}/duplicates",
  operationId: "listImportDuplicatePreview",
  summary:
    "Before «Застосувати» (IMP-04 FR 1–6, IMP-08 FR 6): the rows of a parsed file the apply would not write as new ones — «дубль», «уже імпортовано», «повтор у файлі», «Можливий дубль», «замінено», злиття — with what each matches, by the apply's own plan against the account's transactions as they are now; read only, a page at a time by row",
  access: READ,
  list: true,
  request: { params: fileParams, query: pageQuery },
  problems: ["BATCH_STATE_CONFLICT", "IMPORT_PLAN_TOO_LARGE"],
  response: {
    status: 200,
    description: "A page of the file's duplicate preview",
    schema: pageOf(duplicateSchema).extend({
      /**
       * The file's account; null — none chosen yet (nothing is planned), or the file has several accounts (planned
       * account by account).
       */
      accountId: z.uuid().nullable(),
      /**
       * An earlier file of the batch goes to one of the same accounts: the apply plans this file after that one is written, so
       * its rows (not seen here) may match this file's rows too.
       */
      afterEarlierFile: z.boolean(),
      /**
       * IMP-08@main-flows FR 6: how many rows of the file «Застосувати» would write into each account, as they stand now;
       * null — not known yet (no account chosen, or `afterEarlierFile`).
       */
      toWrite: z.array(z.object({ accountId: z.uuid(), rows: z.number().int().min(0) })).nullable(),
    }),
  },
  handler: async ({ params, query }, ctx) => {
    owner(ctx);
    const open = opener(ctx);
    const { parse, preview } = importSessionsServices(ctx);
    if (!parse || !preview) throw new ApiProblem("INTERNAL");
    const { householdId } = ctx.principal;
    const after = query.cursor ? decodeCursor(query.cursor, rowCursor).r : 0;
    const out = await guarded(() =>
      duplicatePreviewOf(
        (work) => inSpace(ctx, (q) => work(applyTx(q))),
        open,
        {
          plan: (deps, request) => planImport(deps, householdId, request),
          candidates: preview.candidates,
          creditCard: async (accountId) =>
            (await parse.accounts.postingAccount(householdId, accountId))?.kind === "credit-card",
        },
        params.batchId,
        params.fileId,
      ),
    );
    const rest = out.rows.filter((r) => r.row > after);
    const page = rest.slice(0, query.limit);
    return {
      accountId: out.accountId,
      afterEarlierFile: out.afterEarlierFile,
      toWrite: out.toWrite === null ? null : [...out.toWrite],
      items: page.map(presentDuplicate),
      nextCursor: rest.length > query.limit ? encodeCursor({ r: page.at(-1)!.row }) : null,
    };
  },
});

const originalSchema = z.object({
  /** 1-based; a page past the end has no rows. */
  page: z.number().int(),
  pages: z.number().int(),
  /** Lines of the file. */
  lines: z.number().int(),
  /** 1-based header row of the table; null — none found. */
  headerRow: z.number().int().nullable(),
  /** Columns shown, and the widest row's width (the rest of a wider row is cut). */
  columns: z.number().int(),
  width: z.number().int(),
  /** `row` is 1-based, as in the review's rows; `cells` are plain text. */
  rows: z.array(z.object({ row: z.number().int(), cells: z.array(z.string()) })),
});

export const getImportFileOriginalRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/files/{fileId}/review/original",
  operationId: "getImportFileOriginal",
  summary:
    "The original of a parsed file for the pane «оригінал» (IMP-08 FR 4, AC2, AC15): one page of its lines as text cells (50 rows, 40 columns, 120 characters a cell at most), read in the isolated parse worker from the stored original with the encoding and delimiter the parse chose; the numbers of the rows are the review's rows. An IBAN or a card number in a cell keeps its last 4 characters; the file's bytes are never sent",
  access: READ,
  request: {
    params: fileParams,
    query: z.object({ page: z.coerce.number().int().min(1).max(10_000).default(1) }),
  },
  problems: ["BATCH_STATE_CONFLICT"],
  response: { status: 200, description: "A page of the file's original", schema: originalSchema },
  handler: async ({ params, query }, ctx) => {
    owner(ctx);
    const open = opener(ctx);
    const { parse } = importSessionsServices(ctx);
    if (!parse?.original) throw new ApiProblem("INTERNAL");
    const { householdId } = ctx.principal;
    const target = await guarded(() =>
      inSpace(ctx, (q) => originalTarget(batchesTx(q), open, params.batchId, params.fileId)),
    );
    const page = await parse.original.page(
      householdId,
      target.fileId,
      target.recipeId,
      target.reading,
      query.page,
    );
    if (!page) throw new ApiProblem("NOT_FOUND");
    const masked = maskedOriginal(page, target.columnsOfUpload ? target.analysis : undefined);
    return { ...masked, rows: masked.rows.map((r) => ({ row: r.row, cells: [...r.cells] })) };
  },
});

const tableSchema = z.object({
  /** The sheets of the workbook in order, and the one shown. */
  sheets: z.array(z.string()),
  sheet: z.string(),
  /** Rows of the sheet up to its last one with a cell: «показано N з M рядків». */
  totalRows: z.number().int(),
  /** 1-based first row of the window. */
  from: z.number().int(),
  /** Columns shown (at most 64) and the widest row's width (the rest of a wider row is cut). */
  columns: z.number().int(),
  width: z.number().int(),
  /** `row` is 1-based, as in the sheet; `cells` are plain text. */
  rows: z.array(z.object({ row: z.number().int(), cells: z.array(z.string()) })),
});

export const getImportFileTableRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/files/{fileId}/review/table",
  operationId: "getImportFileTable",
  summary:
    "The raw table of a parsed XLSX file for the rule editor (IMP-09 FR 2, FR 12): a window of one sheet's cells as text — `rows` rows from `from` (default 200, at most 500), the first 64 columns, a cell cut at 200 characters — read in the isolated parse worker from the stored original; the sheet is chosen by name (default the first). Reads only; an IBAN or a card number in a cell keeps its last 4 characters; the file's bytes are never sent. A text file has no window (the editor takes its table from the original in the browser): 404, as an unknown sheet",
  access: READ,
  request: {
    params: fileParams,
    query: z.object({
      sheet: z.string().min(1).max(100).optional(),
      from: z.coerce.number().int().min(1).max(1_048_576).default(1),
      rows: z.coerce.number().int().min(1).max(TABLE_WINDOW_LIMITS.maxRows).default(TABLE_WINDOW_LIMITS.rows),
    }),
  },
  problems: ["BATCH_STATE_CONFLICT"],
  response: { status: 200, description: "A window of the file's raw table", schema: tableSchema },
  handler: async ({ params, query }, ctx) => {
    owner(ctx);
    const open = opener(ctx);
    const { parse } = importSessionsServices(ctx);
    if (!parse?.original) throw new ApiProblem("INTERNAL");
    const { householdId } = ctx.principal;
    const target = await guarded(() =>
      inSpace(ctx, (q) => originalTarget(batchesTx(q), open, params.batchId, params.fileId)),
    );
    const window = await parse.original.table(householdId, target.fileId, {
      ...(query.sheet !== undefined ? { sheet: query.sheet } : {}),
      from: query.from,
      rows: query.rows,
    });
    if (!window) throw new ApiProblem("NOT_FOUND");
    const masked = maskedTable(window, target.columnsOfUpload ? target.analysis : undefined);
    return {
      ...masked,
      sheets: [...masked.sheets],
      rows: masked.rows.map((r) => ({ row: r.row, cells: [...r.cells] })),
    };
  },
});

const moneyOut = z.object({ amount: z.string(), currency: z.string() });

export const getImportTableComparisonRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/files/{fileId}/comparison",
  operationId: "getImportTableComparison",
  summary:
    "Before «Застосувати» (IMP-04@main-flows FR 3, FR 4, AC4; IMP-18@main-flows FR 1): a parsed table compared by its rows' fingerprints with the rows imported from a table before into each of its accounts — every row «Без змін», «Змінені» (the one field and the default of «Взяти») or «Нові», the known rows «Зниклі з таблиці» (default «Лишити»), and the counts of the pills; the apply writes only the new rows. `reimport` false — no earlier import of this table (or a statement, or no account yet). Read only",
  access: READ,
  request: { params: fileParams },
  problems: ["BATCH_STATE_CONFLICT", "IMPORT_PLAN_TOO_LARGE"],
  response: {
    status: 200,
    description: "The comparison of the file with its earlier import",
    schema: z.object({
      reimport: z.boolean(),
      rows: z.array(
        z.object({
          row: z.number().int(),
          accountId: z.uuid(),
          kind: z.enum(["unchanged", "new", "changed"]),
          /** The transaction the row stands for («Без змін», «Змінені»). */
          of: z.uuid().optional(),
          field: z.enum(["date", "amount", "description", "category"]).optional(),
          take: z.enum(["sheet", "as-is", "bank"]).optional(),
          yourChange: z.boolean().optional(),
          /** The row's fingerprint as the apply writes it: what «Взяти» of a changed row stores. */
          fingerprint: z.string(),
          /** «У таблиці тепер»: the row as the new table writes it (an IBAN or card number keeps its last 4). */
          sheet: z.object({
            date: z.iso.date(),
            amount: moneyOut,
            description: z.string().nullable(),
            category: z.string().nullable(),
          }),
        }),
      ),
      /** «Зниклі з таблиці»: the default is «Лишити» (IMP-04@main-flows FR 4), «Прибрати» is the person's. */
      missing: z.array(
        z.object({ transactionId: z.uuid(), accountId: z.uuid(), decision: z.literal("keep") }),
      ),
      counts: z.object({
        all: z.number().int(),
        changed: z.number().int(),
        new: z.number().int(),
        missing: z.number().int(),
        unchanged: z.number().int(),
      }),
    }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const open = opener(ctx);
    const { preview } = importSessionsServices(ctx);
    if (!preview) throw new ApiProblem("INTERNAL");
    const { householdId } = ctx.principal;
    const engineOn = engineFlagOf(importSessionsServices(ctx), householdId);
    const out = await guarded(() =>
      tableComparisonOf(
        (work) => inSpace(ctx, (q) => work(applyTx(q))),
        open,
        {
          engineOn,
          compare: (accountId, rows) =>
            compareTableRows({ importCandidates: preview.candidates }, householdId, { accountId, rows }),
        },
        params.batchId,
        params.fileId,
      ),
    );
    return {
      reimport: out.reimport,
      rows: out.rows.map((r) => ({
        row: r.row,
        accountId: r.accountId,
        kind: r.kind,
        ...(r.kind !== "new" ? { of: r.of } : {}),
        ...(r.kind === "changed" ? { field: r.field, take: r.take, yourChange: r.yourChange } : {}),
        fingerprint: r.fingerprint,
        sheet: {
          date: r.sheet.date,
          amount: r.sheet.amount.toJSON(),
          description: r.sheet.description,
          category: r.sheet.category,
        },
      })),
      missing: out.missing.map((m) => ({ ...m, decision: "keep" as const })),
      counts: out.counts,
    };
  },
});

const currencyReadingSchema = z.object({
  currency: z.string().nullable(),
  multiCurrency: z.boolean(),
  currencyBasis: z.enum(CURRENCY_BASES).meta(extensible),
  currencyBasisColumn: z.string().nullable(),
});
const moneyText = z.object({ amount: z.string(), currency: z.string() });

export const previewImportAccountCurrencyRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/account-currency/preview",
  operationId: "previewImportAccountCurrency",
  summary:
    "IMP-08@main-flows FR 7: what another currency of an account of a file would change — counts, up to 3 examples and the balance check. Stores nothing; the choice is the decision «account-currency»",
  access: { permission: "household.data.write", feature: "data.import" },
  bodyLimitBytes: 4 * 1024,
  request: {
    params: z.object({ batchId: z.uuid() }),
    body: z.strictObject({
      fileId: z.uuid(),
      account: z.string().regex(/^(a\d{1,3}|own)$/),
      currency: z
        .string()
        .regex(/^[A-Z]{3,10}$/)
        .nullable(),
      multiCurrency: z.boolean(),
    }),
  },
  problems: [
    "BATCH_STATE_CONFLICT",
    "IMPORT_DECISION_INVALID",
    "IMPORT_REPARSE_REFUSED",
    "IMPORT_PARSE_INVALID",
  ],
  response: {
    status: 200,
    description: "The effect of the choice",
    schema: z.object({
      previous: currencyReadingSchema,
      next: currencyReadingSchema,
      rowsChanged: z.number().int(),
      rowsToAsk: z.number().int(),
      examples: z
        .array(
          z.object({
            date: z.string(),
            description: z.string(),
            before: moneyText,
            after: moneyText.nullable(),
            purchase: moneyText.nullable(),
          }),
        )
        .max(CURRENCY_PREVIEW_EXAMPLES),
      balanceCheck: z.enum(["matches", "differs", "unknown"]).meta(extensible),
      reopened: z
        .array(z.object({ table: z.number().int().nullable(), field: z.string().meta(extensible) }))
        .optional()
        .meta({
          description: "ENG-05@engine FR 10: the answers the choice asks again; only for a file read anew",
        }),
      decisionsLost: previewSchema.shape.decisionsLost.optional().meta({
        description:
          "ENG-05@engine FR 10: the person's decisions the new reading would not keep; only for a file read anew",
      }),
    }),
  },
  handler: async ({ params, body }, ctx) => {
    owner(ctx);
    const { parse } = importSessionsServices(ctx);
    const wallets = async (id: string) => (await walletsOf(ctx, [id])).get(id);
    const choice = { kind: "account-currency" as const, ...body };
    // ENG-05@engine FR 10: the new engine's files are read again with the choice.
    // ENG-08@engine FR 16: the flag asked once for the whole request.
    const pinned = parse?.reparse ? await pinEngine(parse.reparse, ctx.principal.householdId) : undefined;
    const anew = await pinned?.newEngine(ctx.principal.householdId);
    const open = opener(ctx);
    const out: Awaited<ReturnType<typeof previewCurrencyChoice>> = anew
      ? await reparseGuarded(() =>
          previewCurrencyChoice({ ...reparseContext(ctx), ports: pinned! }, wallets, params.batchId, choice),
        )
      : await guarded(() =>
          inSpace(ctx, (q) => previewAccountCurrency(applyTx(q), open, wallets, params.batchId, choice)),
        );
    const { reopened, decisionsLost, ...shown } = out;
    return {
      ...shown,
      examples: [...shown.examples],
      ...(reopened ? { reopened: reopened.map((r) => ({ ...r })) } : {}),
      ...(decisionsLost
        ? { decisionsLost: decisionsLost.map((l) => ({ ...l, accounts: [...l.accounts] })) }
        : {}),
    };
  },
});

const fillPreviewSchema = z.object({
  columns: z
    .array(z.object({ column: z.number().int(), header: z.string(), rows: z.number().int() }))
    .meta({ description: "Columns of no role that hold a number on a row with an empty amount" }),
  preview: z
    .object({
      rows: z.number().int().meta({ description: "The rows the choice fills" }),
      stillEmpty: z.number().int().meta({ description: "The rows that stay without an amount" }),
      unsureSign: z.number().int().meta({ description: "Filled rows whose direction is not confirmed" }),
      examples: z
        .array(
          z.object({
            row: z.number().int(),
            date: z.string().nullable(),
            description: z.string(),
            amount: z.string(),
            currency: z.string(),
          }),
        )
        .max(FILL_PREVIEW_EXAMPLES),
    })
    .nullable()
    .meta({ description: "Null without `column` and `currency`" }),
});

export const previewImportFillChoiceRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/files/{fileId}/review/fill-amount/preview",
  operationId: "previewImportFillChoice",
  summary:
    "IMP-05@main-flows: the columns that may fill the empty amounts of a file and, with `column` and `currency`, how many rows the choice fills, up to 3 of them and how many stay without an amount. Stores nothing; the choice is the decision «fill-amount»",
  access: { permission: "household.data.write", feature: "data.import" },
  bodyLimitBytes: 4 * 1024,
  request: {
    params: fileParams,
    body: z.strictObject({
      column: z.number().int().min(1).max(1000).optional(),
      currency: z
        .string()
        .regex(/^[A-Z]{3,10}$/)
        .optional(),
    }),
  },
  problems: ["BATCH_STATE_CONFLICT", "IMPORT_DECISION_INVALID"],
  response: {
    status: 200,
    description: "The columns that may be offered and the effect of the choice",
    schema: fillPreviewSchema,
  },
  handler: async ({ params, body }, ctx) => {
    owner(ctx);
    const open = opener(ctx);
    const { column, currency } = body;
    const out = await guarded(() =>
      inSpace(ctx, (q) =>
        previewFillAmount(
          applyTx(q),
          open,
          params.batchId,
          params.fileId,
          column !== undefined && currency !== undefined ? { column, currency } : null,
        ),
      ),
    );
    return structuredClone(out) as z.input<typeof fillPreviewSchema>;
  },
});

const leaveOutSchema = z.object({
  rowCount: z.number().int().meta({
    description:
      "The rows of the whole batch that cannot be written, also those that still wait for a sign or a reading",
  }),
  files: z.array(
    z.object({
      fileId: z.uuid(),
      rows: z.array(z.number().int()).meta({ description: "The rows that cannot be written" }),
      leftOut: z
        .array(z.number().int())
        .meta({ description: "The rows that cannot be written, left out by their own decision" }),
      /** IMP-05@main-flows FR 7: the rows with fields typed by hand; absent — none. */
      typed: z.array(z.object({ row: z.number().int(), fields: z.array(typedViewSchema) })).optional(),
    }),
  ),
  accounts: z.array(
    z.object({
      fileId: z.uuid(),
      accountId: z.uuid().nullable(),
      name: z.string().nullable(),
      rows: z.number().int(),
      sums: z.array(z.object({ currency: z.string(), income: z.string(), expense: z.string() })),
      unknownAmountRows: z
        .number()
        .int()
        .meta({ description: "Rows with no readable amount: the sum is unknown" }),
      unknownCurrencyRows: z.number().int(),
    }),
  ),
});

export const getImportErrorRowsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/error-rows",
  operationId: "getImportErrorRows",
  summary:
    "The rows with an error of the whole batch, those already left out, and what leaving them out takes from each account (IMP-01 FR 11)",
  access: READ,
  request: { params: batchParams },
  problems: ["BATCH_STATE_CONFLICT"],
  response: { status: 200, description: "Row numbers and sums by account", schema: leaveOutSchema },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const open = opener(ctx);
    const summary = await guarded(() =>
      inSpace(ctx, (q) => leaveOutSummaryOf(batchesTx(q), open, params.batchId)),
    );
    return structuredClone(summary) as unknown as z.input<typeof leaveOutSchema>;
  },
});

export const importReviewRoutes = [
  previewImportAccountCurrencyRoute,
  previewImportFillChoiceRoute,
  getImportErrorRowsRoute,
  getImportFileOriginalRoute,
  getImportFileTableRoute,
  getImportFileReviewRoute,
  listImportReviewRowsRoute,
  listImportDuplicatePreviewRoute,
  getImportTableComparisonRoute,
];
