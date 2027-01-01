import { z } from "zod";

import { decodeCursor, encodeCursor, pageOf, pageQuery } from "../../../../platform/http/pagination.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute } from "../../../../platform/http/route.ts";
import { TABLE_ANSWER_KEYS } from "../../../file-parsers/index.ts";
import {
  AnswersRefused,
  applyAnswers,
  engineReadingOf,
  engineRowsOf,
  FILE_ANSWER_KEYS,
} from "../../application/index.ts";
import {
  extensible,
  fileParams,
  present,
  previewSchema,
  reparseContext,
  reparseGuarded,
  WRITE,
} from "./reparse-routes.ts";
import { owner } from "./routes.ts";
import { handOffNow, importSessionsServices } from "./services.ts";

/**
 * What the new engine read in a file and the person's answers to its open fields (ENG-08@engine FR 5–7, FR 13), under
 * the re-parse's access and gate. A batch or a file of another space is «not found», a scoped member sees no batch.
 * Nothing of a row, an answer or a number goes to a log or an error.
 */
const MODULE = "import-sessions";
const code = z.string().meta(extensible);
const ids = z.record(z.string(), z.string());

/** A table's answers, as given and as returned. */
const tableAnswers = z.object({
  moneyOrDebt: code.optional(),
  /**
   * Which column is what, by the role's name: the amount's is a number or `{out, in}`, the balance's a number or null.
   * A record, so a column's number is never typed as a money field (NFR-06).
   */
  roles: z
    .record(z.string(), z.union([z.number().int(), z.record(z.string(), z.number().int()), z.null()]))
    .optional(),
  number: code.optional(),
  states: z.array(z.object({ value: z.string(), meaning: code })).optional(),
  recordClasses: z.array(z.object({ record: z.number().int(), value: code })).optional(),
  dateOrder: code.optional(),
  year: z.number().int().optional(),
  primaryDate: z.number().int().optional(),
  currency: z
    .object({ kind: code, code: z.string().optional(), rest: z.string().nullable().optional() })
    .optional(),
  /** A typed sum, exact decimal text. */
  debited: z
    .array(z.object({ record: z.number().int(), value: z.string(), rateDate: z.string().optional() }))
    .optional(),
  direction: z
    .array(
      z.object({
        field: code,
        type: z.string().optional(),
        row: z.number().int().optional(),
        value: code,
      }),
    )
    .optional(),
  feeIncluded: z.boolean().optional(),
});

const answersSchema = z.object({
  encoding: z.string().optional(),
  delimiter: z.string().optional(),
  accounts: z.object({ split: code.optional(), owners: ids.optional() }).optional(),
  oldYear: z.union([z.number().int(), z.array(z.number().int())]).optional(),
  /** ENG-07@engine FR 12: the bank's closing balance as typed, and the opening one where no start was known. */
  balance: z.object({ closing: z.string(), opening: z.string().optional() }).optional(),
  /** By the first record of the table. */
  tables: z.record(z.string(), tableAnswers).optional(),
});

/** ENG-08@engine FR 3: a row as one variant reads it; money is exact decimal text. */
const variantRead = z.object({
  record: z.number().int(),
  date: z.string().nullable(),
  amount: z.string().nullable(),
  /** The amount without a sign: what is read of a row whose direction is still open. */
  magnitude: z.string().nullable(),
  fee: z.string().nullable(),
  balance: z.string().nullable(),
  currency: z.string().nullable(),
  original: z.object({ amount: z.string(), currency: z.string().nullable() }).nullable(),
  marks: z.array(code),
  pending: z.boolean().optional(),
  rateDate: z.string().optional(),
});

const breakRow = z.object({
  record: z.number().int(),
  date: z.string().nullable(),
  text: z.string().nullable(),
  amount: z.string(),
  balance: z.string(),
});
const breakPair = z.object({
  before: breakRow,
  after: breakRow,
  expected: z.string(),
  difference: z.string(),
});

const readingSchema = z.object({
  parseId: z.uuid(),
  status: z.object({
    status: code,
    groups: z.array(
      z.object({
        account: z.string().nullable(),
        currency: z.string().nullable(),
        status: code,
        reason: code,
        difference: z.object({ kind: code, value: z.string() }).nullable(),
        review: z.array(z.number().int()),
        /** IMP-17@engine: pairs of neighbouring rows around each break; absent in a reading stored earlier. */
        breaks: z.object({ count: z.number().int(), pairs: z.array(breakPair) }).optional(),
        looks: z.enum(["missing", "half", "sign", "comma"]).optional(),
      }),
    ),
    outOfMovement: z.array(z.number().int()),
  }),
  open: z.array(
    z.object({
      field: code,
      table: z.number().int().nullable(),
      tables: z.array(z.number().int()).optional(),
      block: z.number().int().nullable(),
      /** Changes an amount, date, sign, currency, account or the number of operations. */
      blocks: z.boolean(),
      /** `reads` are aligned with the rows shown; null — this variant reads no operation in that row. */
      variants: z.array(
        z.object({
          answers: answersSchema,
          reads: z.array(variantRead.nullable()).optional(),
          /** A template that puts this variant first (IMP-07@engine FR 1); it is not chosen. */
          from: z.object({ kind: code, name: z.string().optional() }).optional(),
        }),
      ),
      example: z.number().int().nullable(),
      unshown: z.number().int(),
      /** ENG-05@engine AC 11: field `account-currency` — the chosen code and the file's. */
      contradiction: z.object({ chosen: z.string(), file: z.array(z.string()) }).optional(),
    }),
  ),
  accounts: z.object({ splitChoices: z.array(z.enum(["one", "several"])) }).optional(),
  blocks: z.array(
    z.object({
      id: z.number().int(),
      last4: z.string().nullable(),
      sheets: z.array(z.string()),
      currency: z.string().nullable(),
      owner: z.object({ value: z.string().nullable(), basis: code }),
      records: z.number().int(),
      marks: z.array(code),
      /** Its operations and unread rows, and the record of one of them, in `lines`; absent in an older reading. */
      rows: z.number().int().optional(),
      example: z.number().int().nullable().optional(),
    }),
  ),
  skippedSheets: z.array(z.object({ name: z.string(), reason: code })),
  tables: z.array(
    z.object({
      firstRecord: z.number().int(),
      columns: z.array(
        z.object({
          column: z.number().int(),
          header: z.string().nullable(),
          role: code.nullable(),
          /** ENG-06@engine FR 7: how the role is known; absent in a reading stored before it was kept. */
          basis: z.enum(["proof", "strong", "person", "open"]).optional(),
          because: code.optional(),
        }),
      ),
      /** How many rows of the table an answer about it touches. */
      rows: z.number().int(),
    }),
  ),
  /** The rows named by `open[].example` and by the variants' reads: the review's row number and its words. */
  lines: z.array(z.object({ record: z.number().int(), row: z.number().int(), text: z.string().nullable() })),
  review: z.boolean(),
  /**
   * ENG-09@engine FR 3: what account memory offers for fields, by table; a field stays open until answered. A
   * `conflict` or `format-changed` mark may also name a proven field that memory contradicts: `review` is then true.
   */
  remembered: z
    .array(
      z.object({
        table: z.number().int(),
        format: z.object({ id: z.uuid(), version: z.number().int(), number: z.number().int() }),
        /** The share of the column names the file has in common with the format, 0.5 to 1. */
        similarity: z.number(),
        /** Columns of the file that changed or appeared, from 0. */
        changedColumns: z.array(z.number().int()),
        /** `answers` are sent as they are to answer the field; empty for every mark but `as-previous`. */
        fields: z.array(
          z.object({
            field: code,
            answers: answersSchema,
            mark: code,
            afterHints: z.literal(true).optional().meta({
              description:
                "The field is not open yet: it opens once other offers are answered (ENG-09 AC 1). Only with `as-previous`. After the person's one confirmation, send its `answers` with those of the open offers in one POST …/reading/answers, lists such as `states` and `direction` joined; an answer the engine does not take is told in `reopened`",
            }),
          }),
        ),
        /** ENG-09@engine FR 9: false — «not checked against previous operations». */
        checked: z.boolean().optional(),
      }),
    )
    .optional(),
  /** ENG-08@engine FR 11: the rows by what they became; `operations` and `skipped` are every row once. */
  counts: z.object({
    operations: z.number().int(),
    skipped: z.array(z.object({ class: code, count: z.number().int() })),
    unplaced: z.number().int(),
  }),
  answers: answersSchema,
  /** ENG-07@engine FR 12: what may be typed for the file now; null — nothing. */
  balanceEntry: z.enum(["closing", "closing-and-opening"]).nullable(),
});

export const getImportEngineReadingRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/files/{fileId}/reading",
  operationId: "getImportEngineReading",
  summary:
    "What the new engine read in a parsed file (ENG-08 FR 6): the status with its groups, the open fields with their variants, the account blocks, skipped sheets, columns, and the answers in force. `reading` is null when the file's parse has no such reading. An IBAN or a card or account number keeps its last 4 characters",
  access: WRITE,
  request: { params: fileParams },
  problems: [],
  response: {
    status: 200,
    description: "The reading, or null",
    schema: z.object({ reading: readingSchema.nullable() }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const view = await reparseGuarded(() =>
      engineReadingOf(reparseContext(ctx), params.batchId, params.fileId),
    );
    if (!view) return { reading: null };
    return {
      reading: {
        ...(view.reading as unknown as z.input<typeof readingSchema>),
        parseId: view.parseId,
        answers: view.answers as unknown as z.input<typeof answersSchema>,
        balanceEntry: view.balanceEntry,
      },
    };
  },
});

const rowSchema = z.object({
  record: z.number().int(),
  /** The review's row number; null — the engine does not say which. */
  row: z.number().int().nullable(),
  class: code,
  /** Why the row is no operation; null for one that was read. */
  reason: code.nullable(),
  marks: z.array(code),
  text: z.string().nullable(),
  date: z.string().nullable(),
  amount: z.string().nullable(),
  fee: z.string().nullable(),
  balance: z.string().nullable(),
  currency: z.string().nullable(),
  original: z.object({ amount: z.string(), currency: z.string().nullable() }).nullable(),
  pending: z.boolean(),
  rateDate: z.string().nullable(),
});

const rowsCursor = z.object({ p: z.uuid(), r: z.number().int().min(0) });

export const listImportEngineRowsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/files/{fileId}/reading/rows",
  operationId: "listImportEngineRows",
  summary:
    "The rows of the new engine's reading of a parsed file (ENG-08 FR 10, FR 11), a page at a time in file order: `view=operations` — the operations read, `view=skipped` — every other row with its reason; `class` narrows either. Empty with `parseId` null when there is no reading; a cursor of another parse is 409 BATCH_STATE_CONFLICT. An IBAN or a card or account number keeps its last 4 characters",
  access: WRITE,
  list: true,
  request: {
    params: fileParams,
    query: pageQuery.extend({
      view: z.enum(["operations", "skipped"]),
      class: z.string().max(40).optional(),
    }),
  },
  problems: ["BATCH_STATE_CONFLICT"],
  response: {
    status: 200,
    description: "A page of the reading's rows",
    schema: pageOf(rowSchema).extend({ parseId: z.uuid().nullable() }),
  },
  handler: async ({ params, query }, ctx) => {
    owner(ctx);
    const cursor = query.cursor ? decodeCursor(query.cursor, rowsCursor) : null;
    const page = await reparseGuarded(() =>
      engineRowsOf(reparseContext(ctx), params.batchId, params.fileId, {
        view: query.view,
        ...(query.class !== undefined && { class: query.class }),
        limit: query.limit,
        after: cursor && { parseId: cursor.p, record: cursor.r },
      }),
    );
    return {
      parseId: page.parseId,
      items: page.rows as unknown as z.input<typeof rowSchema>[],
      nextCursor: page.more ? encodeCursor({ p: page.parseId!, r: page.rows.at(-1)!.record }) : null,
    };
  },
});

const clearable = [...TABLE_ANSWER_KEYS, ...FILE_ANSWER_KEYS];

export const answerImportEngineReadingRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/files/{fileId}/reading/answers",
  operationId: "answerImportEngineReading",
  summary:
    "Keeps the person's answers to the new engine's open fields with the file and reads it again with them at once (ENG-08 FR 5–7, FR 13), against the reading `parseId`: another one now is 409 BATCH_STATE_CONFLICT. An answer that depends on a changed one, or that the file cannot be read with, is dropped and told in `reopened`; decisions on rows present in both readings are carried",
  access: WRITE,
  bodyLimitBytes: 256 * 1024,
  request: {
    params: fileParams,
    body: z.strictObject({
      parseId: z.uuid(),
      set: z
        .strictObject({
          encoding: z.unknown().optional(),
          delimiter: z.unknown().optional(),
          oldYear: z.unknown().optional(),
          balance: z.unknown().optional(),
          accounts: z
            .strictObject({ split: z.unknown().optional(), owners: z.unknown().optional() })
            .optional(),
          tables: z.record(z.string().regex(/^(0|[1-9]\d{0,8})$/), z.unknown()).optional(),
        })
        .optional()
        .meta({
          description:
            "The new answers, in the shape of `reading.answers` (a variant's `answers` may be sent as it is); lists are merged by what names an item",
        }),
      clear: z
        .array(
          z.strictObject({
            /** The table's first record; null — an answer of the whole file. */
            table: z.number().int().min(0).nullable(),
            // Not an enum: one of its names would put a word of FIN-04 FR 8 into the contract.
            field: z.string().refine((name) => (clearable as readonly string[]).includes(name)),
          }),
        )
        .max(100)
        .optional(),
    }),
  },
  problems: [
    "BATCH_STATE_CONFLICT",
    "IMPORT_BATCH_APPLIED",
    "IMPORT_PARSE_INVALID",
    "IMPORT_REPARSE_REFUSED",
  ],
  response: {
    status: 200,
    description: "What the new reading changed, the batch's state, its parse and the answers reopened",
    schema: previewSchema.extend({
      state: code,
      parseId: z.uuid(),
      reopened: z.array(z.object({ table: z.number().int().nullable(), field: code })),
    }),
  },
  handler: async ({ params, body }, ctx) => {
    owner(ctx);
    const context = reparseContext(ctx);
    const { audit } = importSessionsServices(ctx);
    const { result, handOffs } = await reparseGuarded(async () => {
      try {
        return await applyAnswers(context, ctx.principal.userId, params.batchId, params.fileId, {
          parseId: body.parseId,
          ...(body.set && { set: body.set as object }),
          ...(body.clear && { clear: body.clear }),
        });
      } catch (error) {
        if (error instanceof AnswersRefused)
          throw new ApiProblem("IMPORT_PARSE_INVALID", {
            errors: error.errors.map((e) => ({ in: "body" as const, ...e })),
          });
        throw error;
      }
    });
    await handOffNow(audit, context.householdId, handOffs);
    return {
      ...present(result),
      state: result.state,
      parseId: result.parseId,
      reopened: result.reopened.map((r) => ({ ...r })),
    };
  },
});

export const importEngineReadingRoutes = [
  getImportEngineReadingRoute,
  listImportEngineRowsRoute,
  answerImportEngineReadingRoute,
];
