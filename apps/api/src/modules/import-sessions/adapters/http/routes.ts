import { inSpace } from "./space.ts";
import { z } from "zod";
import { decodeCursor, encodeCursor, pageOf, pageQuery } from "../../../../platform/http/pagination.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, DOWNLOAD_RESPONSE, type ProtectedContext } from "../../../../platform/http/route.ts";
import {
  bankName,
  fingerprintOf,
  FLAG_SEVERITY,
  looksLikeHistory,
  USER_ANALYSIS_ROLES,
  type BatchFlagCode,
} from "../../../file-parsers/index.ts";
import { PlanTooLargeError, planImport } from "../../../duplicate-matching/index.ts";
import { FileNotFoundError, UploadMemoryBusyError } from "../../../file-storage/index.ts";
import {
  ImportBusy,
  ImportRollbackBusy,
  ImportWriteRefused,
  ROLLBACK_MODES,
} from "../../../transactions/index.ts";
import {
  addFiles,
  applyBatch,
  stopApply,
  RejectedFile,
  batchResult,
  followUpOf,
  pairAndRecord,
  rerunPairing,
  hasFollowUp,
  ApplyAccountRefused,
  ApplyCategoryRefused,
  CREATED_CATEGORIES_MAX,
  FILE_CATEGORIES_MODES,
  FILE_CATEGORY_ACTIONS,
  ApplyNotReady,
  ADDED_WALLETS_MAX,
  CREATED_ACCOUNTS_MAX,
  ApplyPairsReturned,
  ApplyStopped,
  ApplyRowsRefused,
  ApplyTooLarge,
  ReviewFilterRefused,
  accountRowCounts,
  accountRows,
  CURRENCY_BASES,
  currencyFieldsOf,
  currencyReadings,
  existingAccountOf,
  ApplyUnsupported,
  BALANCE_CHOICES,
  balanceStates,
  decide,
  eventRowsOf,
  reissuedOf,
  DecisionRefused,
  DECISIONS_PER_REQUEST,
  FILE_ACCOUNT_ACTIONS,
  decisionsOf,
  DATE_ORDER_CHOICES,
  GROUP_ACTIONS,
  GROUPS,
  READINESS_CODES,
  READINESS_MESSAGES,
  readinessOf,
  ROW_ACTIONS,
  type Decided,
  type DecisionInput,
  type Refusal,
  BatchNotFoundError,
  DraftExistsError,
  BatchStateErrorFor,
  cancelBatch,
  createBatch,
  deleteBatch,
  originalOf,
  viewBatch,
  type Batch,
  type BatchFile,
  type FileOutcome,
  type FileRejection,
  type SpaceTx,
  ParseRateLimited,
  ParseRequestRefused,
  parseRefusal,
  parseViewOf,
  removeImportFile,
  requestParse,
  type ParseBatchesTx,
  rereadForKind,
  ownBoundFiles,
  rowsOf,
  composeFileCategories,
  fileCategoryQuestions,
  fileCategoryRead,
  RollbackExpired,
  rollbackBatch,
  mayCancelImport,
  rollbackUntil,
  cleanupPortsFor,
  previewCleanup,
  ADD_CURRENCIES_MAX,
  type FileParse,
  type FileReview,
  type ParseRequest,
  filesToReadAgain,
  pinEngine,
  READ_AGAIN,
  READ_AGAIN_MESSAGE,
  ReadAgainRequired,
  balanceSnapshot,
} from "../../application/index.ts";
import {
  ACCOUNT_MATCHES,
  BATCH_LIMITS,
  BATCH_STATES,
  BatchStateError,
  ErrorFileTooLarge,
} from "../../domain/index.ts";
import { formsOf, JOIN_REASONS } from "../../application/account-join.ts";
import { namedAccounts, proposalOfRow, type SpaceAccounts } from "../../application/account-proposals.ts";
import { PROPOSAL_KINDS } from "../../domain/index.ts";
import { applyTx, batchesTx } from "../db/store.ts";
import { memoryFailed } from "../parse-ports.ts";
import { formatUsesTx } from "../db/format-uses.ts";
import { maskNumbers, type AccountIbanTails } from "../../domain/index.ts";
import { maskText } from "../../application/mask-text.ts";

export { maskNumbers };
import { storageRejection } from "../parse-ports.ts";
import {
  handOffNow,
  importSessionsServices,
  type ParseServices,
  type ImportSessionsServices,
} from "./services.ts";
import { opener } from "./opener.ts";
import { logEvent } from "../../../../platform/telemetry/signals.ts";

/**
 * Import batches (IMP-01@PoC FR 1, FR 3, FR 6, FR 7, FR 10, FR 12, FR 13, FR 21; IMP-19@PoC FR 5; wave 2 row 39): create
 * a batch, upload files to it (multipart, read on the stream under one budget, each stored by file-storage), list and
 * read batches, cancel or delete one, open an original through a signed link of ≤ 15 minutes. The space is the session's
 * (П-5): a batch, a file or a link of another space is «not found». A scoped member sees no batch (00-general «Область
 * доступу»: imports are the Owner's; PoC has one user). Behind the release flag `data.import` under the feature key of the
 * same name; no plan limit or quota — only the technical ceilings, the same for every plan (FR 13, FR 18; never 402).
 */
const MODULE = "import-sessions";
const FEATURE = "data.import";
const READ = { permission: "household.data.read", feature: FEATURE } as const;
const WRITE = { permission: "household.data.write", feature: FEATURE } as const;

const batchParams = z.object({ batchId: z.uuid() });

const ceilingSchema = z.object({ name: z.string(), limit: z.number().int() });
const rejectionSchema = z.object({
  code: z.string().meta({ "x-extensible-enum": true }),
  ceiling: ceilingSchema.optional(),
  sizeBytes: z.number().int().optional(),
  message: z.object({ uk: z.string(), en: z.string() }),
});

const fileSchema = z.object({
  id: z.uuid(),
  position: z.number().int(),
  fileName: z.string(),
  status: z.enum(["accepted", "rejected"]),
  format: z.enum(["csv", "tsv", "xlsx", "xls"]).nullable(),
  sizeBytes: z.number().int().nullable(),
  rejectionCode: z.string().nullable(),
  createdAt: z.string(),
});

export const batchSchema = z.object({
  id: z.uuid(),
  name: z.string().nullable(),
  state: z.enum(BATCH_STATES),
  version: z.number().int(),
  createdAt: z.string(),
  lastActionAt: z.string(),
  /** #654: «застосовано» with its apply still in progress (the rows being written; settled by a retry or the daily recovery). */
  applying: z.boolean(),
  /**
   * IMP-16 FR 1, AC4: «застосовано» — the last moment «Відкотити» is offered (30 days after the apply finished); null —
   * not applied, still applying, or rolled back. Past it the client shows no «Відкотити».
   */
  rollbackUntil: z.string().nullable(),
  /** IMP-16@import FR 1, AC10: whether this user may cancel the import (its author, the Owner or an Admin). */
  cancelAllowed: z.boolean().optional(),
  /** Accepted and rejected files of the batch. */
  files: z.object({ accepted: z.number().int(), rejected: z.number().int() }),
});

const batchDetailSchema = batchSchema.extend({
  fileList: z.array(fileSchema),
  applyProgress: z
    .object({ done: z.number().int(), rows: z.number().int() })
    .nullable()
    .optional()
    .describe(
      "While `applying`: rows handled of the rows being written (IMP-08 FR 13), else null. «Handled», not «saved»: nothing is in the books until the apply ends, and a refused apply writes nothing. Null also before the first save",
    ),
});

function presentFile(f: BatchFile): z.input<typeof fileSchema> {
  return {
    id: f.id,
    position: f.position,
    fileName: f.fileName,
    status: f.fileId ? "accepted" : "rejected",
    format: f.format as z.input<typeof fileSchema>["format"],
    sizeBytes: f.sizeBytes,
    rejectionCode: f.rejectionCode,
    createdAt: f.createdAt.toISOString(),
  };
}

export function presentBatch(
  b: Batch,
  files: readonly BatchFile[],
  principal: ProtectedContext["principal"],
): z.input<typeof batchSchema> {
  const accepted = files.filter((f) => f.fileId).length;
  return {
    id: b.id,
    name: b.name,
    state: b.state,
    version: b.version,
    createdAt: b.createdAt.toISOString(),
    lastActionAt: b.lastActionAt.toISOString(),
    applying: b.applying ?? false,
    rollbackUntil:
      b.state === "applied" && !b.applying && b.appliedAt ? rollbackUntil(b.appliedAt).toISOString() : null,
    cancelAllowed: mayCancelImport(principal, b),
    files: { accepted, rejected: files.length - accepted },
  };
}

/**
 * ENG-08@engine FR 16: the space's engine flag for one request — asked when first needed, then the same answer; without
 * the port it is off.
 */
export function engineFlagOf(services: ImportSessionsServices, householdId: string): () => Promise<boolean> {
  const ask = services.apply?.newEngine ?? services.parse?.reparse?.newEngine;
  let answer: Promise<boolean> | undefined;
  return () => (answer ??= ask ? ask(householdId) : Promise.resolve(false));
}

/** A batch (or file) of another space or unknown: one answer, never a hint that it exists. */
export function refusal(error: unknown): unknown {
  if (error instanceof BatchNotFoundError || error instanceof FileNotFoundError)
    return new ApiProblem("NOT_FOUND");
  // ENG-08@engine FR 16: the answers' refusal names why.
  if (error instanceof ReadAgainRequired)
    return new ApiProblem("BATCH_STATE_CONFLICT", {
      errors: [{ in: "path", path: "batchId", issue: READ_AGAIN }],
    });
  if (error instanceof DraftExistsError) return new ApiProblem("IMPORT_DRAFT_EXISTS");
  if (error instanceof BatchStateError || error instanceof BatchStateErrorFor)
    return new ApiProblem("BATCH_STATE_CONFLICT");
  // IMP-05 FR 7, AC7; the index and the issue's code only, never the value sent.
  if (error instanceof DecisionRefused)
    return new ApiProblem(
      error.issue === "READING_TOO_PRECISE" ? "READING_TOO_PRECISE" : "IMPORT_DECISION_INVALID",
      { errors: [{ in: "body", path: `decisions[${error.index}]`, issue: error.issue }] },
    );
  if (error instanceof ParseRequestRefused)
    return new ApiProblem("IMPORT_PARSE_INVALID", {
      errors: [{ in: "body", path: `files[${error.index}].${error.field}`, issue: error.issue }],
    });
  // IMP-01 FR 11: the apply's refusals — codes and row numbers only, never a value of a row.
  if (error instanceof ApplyNotReady)
    return new ApiProblem("IMPORT_NOT_READY", {
      errors: error.codes.map((code) => ({ in: "path", path: "batchId", issue: code })),
    });
  // IMP-08@main-flows FR 8: an account the batch makes was refused — nothing of the batch is written.
  if (error instanceof ApplyAccountRefused)
    return new ApiProblem("IMPORT_ROWS_REFUSED", {
      errors: [{ in: "path", path: `files[${error.fileId}].accounts[${error.key}]`, issue: error.issue }],
    });
  // IMP-08@main-flows FR 9: a category the batch makes was refused — nothing of the batch is written.
  if (error instanceof ApplyCategoryRefused)
    return new ApiProblem("IMPORT_ROWS_REFUSED", {
      errors: [{ in: "path", path: `files[${error.fileId}].categories[${error.key}]`, issue: error.issue }],
    });
  // IMP-18@main-flows FR 3: new doubtful pairs (with a transaction recorded after the parse) wait on «Перевірка».
  if (error instanceof ApplyPairsReturned)
    return new ApiProblem("BATCH_STATE_CONFLICT", {
      errors: error.rows.map((r) => ({
        in: "path",
        path: `files[${r.fileId}].rows[${r.row}]`,
        issue: "new-pair",
      })),
    });
  if (error instanceof ApplyRowsRefused)
    return new ApiProblem("IMPORT_ROWS_REFUSED", {
      errors: error.rows.map((r) => ({
        in: "path",
        path: r.row === null ? `files[${r.fileId}]` : `files[${r.fileId}].rows[${r.row}]`,
        // «unreadable» says what the row misses.
        issue: r.issue === "unreadable" ? (r.detail ?? r.issue) : r.issue,
      })),
      extensions: { refusedRows: error.refusedRows },
    });
  if (error instanceof ImportWriteRefused) {
    if (error.issue === "account-closed") return new ApiProblem("ACCOUNT_CLOSED");
    // #654: a wallet of the account changed while the rows were planned: nothing written, try again.
    if (error.issue === "account-changed") return new ApiProblem("BATCH_STATE_CONFLICT");
    const issue =
      error.issue === "account-not-found" || error.issue === "file-not-in-batch" ? "account" : error.issue;
    return new ApiProblem("IMPORT_ROWS_REFUSED", {
      errors: [
        {
          in: "path",
          path: error.fileId === null ? "batchId" : `files[${error.fileId}].rows[${error.row ?? 0}]`,
          issue: issue === "amount" ? "too-precise" : issue === "date" ? "unreadable" : issue,
        },
      ],
    });
  }
  if (error instanceof ReviewFilterRefused)
    return new ApiProblem("VALIDATION_FAILED", {
      errors: [{ in: "query", path: "filter", issue: "large-file" }],
    });
  if (error instanceof PlanTooLargeError) return new ApiProblem("IMPORT_PLAN_TOO_LARGE");
  // IMP-04 AC8: «Строк відкату минув»; a row of the batch held by another change — try again.
  if (error instanceof RollbackExpired) return new ApiProblem("IMPORT_ROLLBACK_EXPIRED");
  if (error instanceof ImportRollbackBusy) return new ApiProblem("BATCH_STATE_CONFLICT");
  // #654: the ceiling of rows per apply (split the batch), and of applies of the space at once (try again).
  if (error instanceof ErrorFileTooLarge)
    return new ApiProblem("IMPORT_PLAN_TOO_LARGE", {
      errors: [{ in: "path", path: "fileId", issue: "rows" }],
    });
  if (error instanceof ApplyTooLarge)
    return new ApiProblem("IMPORT_PLAN_TOO_LARGE", {
      errors: [{ in: "path", path: "batchId", issue: "rows" }],
    });
  if (error instanceof ImportBusy) return new ApiProblem("RATE_LIMITED", { retryAfterS: 60 });
  if (error instanceof ApplyStopped) return new ApiProblem("IMPORT_APPLY_STOPPED");
  if (error instanceof ApplyUnsupported)
    return new ApiProblem("IMPORT_APPLY_UNSUPPORTED", {
      errors: [{ in: "path", path: "batchId", issue: error.reason }],
    });
  // #624: the space's parse requests are bounded per hour (a technical ceiling, never 402).
  // IMP-19 follow-up #1627: the shared upload memory of the process is in use — try again in a minute.
  if (error instanceof UploadMemoryBusyError) return new ApiProblem("RATE_LIMITED", { retryAfterS: 60 });
  if (error instanceof ParseRateLimited) return new ApiProblem("RATE_LIMITED", { retryAfterS: 3600 });
  return error;
}

/**
 * BUD-21 FR 3, AC5: an upload whose file was not accepted (file-storage's reason, nothing of it stored) — its code and
 * the ceiling it exceeded, 413 for a size, else 422; the rest as `guarded`.
 */
export async function uploadRefusal<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RejectedFile) {
      const r = error.rejection;
      throw new ApiProblem(r.status === 413 ? "FILE_TOO_LARGE" : "FILE_REJECTED", {
        detail: r.message.en,
        extensions: {
          rejection: {
            code: r.code,
            ...(r.ceiling ? { ceiling: r.ceiling } : {}),
            ...(r.sizeBytes !== undefined ? { sizeBytes: r.sizeBytes } : {}),
          },
        },
      });
    }
    throw refusal(error);
  }
}

export async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw refusal(error);
  }
}

/** The route's transactions, bound to the session's space (П-5). */
const routeTx =
  (ctx: ProtectedContext): SpaceTx =>
  (work) =>
    inSpace(ctx, (q) => work(batchesTx(q)));

export function owner(ctx: ProtectedContext): void {
  if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
}

/**
 * IMP-16@import FR 1, AC10: the Owner and an Admin cancel any import, an Editor only their own batch; a scoped member
 * none. `household.data.write` is also held by every Editor, so the author is checked here; one answer (403) for another's
 * batch and for no batch, so an Editor learns nothing about which ids exist.
 */
async function mayCancelOrRefuse(ctx: ProtectedContext, batchId: string): Promise<void> {
  const { principal } = ctx;
  if (principal.scoped) throw new ApiProblem("FORBIDDEN");
  if (principal.role === "owner" || principal.role === "admin") return;
  const batch = await routeTx(ctx)((tx) => tx.findBatch(batchId));
  if (!batch || !mayCancelImport(principal, batch)) throw new ApiProblem("FORBIDDEN");
}

export const createImportBatchRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches",
  operationId: "createImportBatch",
  summary:
    "Creates an import batch (FR 1): «завантажено», its name optional; files are uploaded to it next. One draft per space (IMP-01@main-flows FR 9): while the space has one, 409 IMPORT_DRAFT_EXISTS",
  access: WRITE,
  create: true,
  problems: ["IMPORT_DRAFT_EXISTS"],
  bodyLimitBytes: 4 * 1024,
  request: { body: z.object({ name: z.string().trim().min(1).max(120).nullable().optional() }).strict() },
  response: { status: 201, description: "The new batch", schema: batchSchema },
  handler: async ({ body }, ctx) => {
    owner(ctx);
    const { deps, audit } = importSessionsServices(ctx);
    const { householdId, userId } = ctx.principal;
    const { result, handOffs } = await guarded(() =>
      routeTx(ctx)((tx) => createBatch(deps, tx, userId, householdId, body.name ?? null)),
    );
    await handOffNow(audit, householdId, handOffs);
    return presentBatch(result, [], ctx.principal);
  },
});

const batchPosition = z.object({ c: z.iso.datetime(), i: z.uuid() });

export const listImportBatchesRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches",
  operationId: "listImportBatches",
  summary: "The space's import batches, newest first (the history of imports, FR 9)",
  access: READ,
  list: true,
  request: { query: pageQuery },
  response: { status: 200, description: "A page of batches", schema: pageOf(batchSchema) },
  handler: async ({ query }, ctx) => {
    owner(ctx);
    const after = query.cursor ? decodeCursor(query.cursor, batchPosition) : null;
    const rows = await routeTx(ctx)(async (tx) => {
      const batches = await tx.listBatches(
        query.limit + 1,
        after ? { createdAt: new Date(after.c), id: after.i } : undefined,
      );
      return Promise.all(batches.map(async (b) => ({ b, files: await tx.files(b.id) })));
    });
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map(({ b, files }) => presentBatch(b, files, ctx.principal)),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor({ c: last.b.createdAt.toISOString(), i: last.b.id })
          : null,
    };
  },
});

export const getImportBatchRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}",
  operationId: "getImportBatch",
  summary:
    "An import batch with its files: accepted ones with format and size, rejected ones with the reason",
  access: READ,
  request: { params: batchParams },
  response: { status: 200, description: "The batch", schema: batchDetailSchema },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    importSessionsServices(ctx);
    const { batch, files } = await guarded(() => routeTx(ctx)((tx) => viewBatch(tx, params.batchId)));
    const application = batch.applying ? await inSpace(ctx, (q) => applyTx(q).application(batch.id)) : null;
    return {
      ...presentBatch(batch, files, ctx.principal),
      fileList: files.map(presentFile),
      applyProgress: (application?.inProgress && application.result.progress) || null,
    };
  },
});

const present = (r: FileRejection | null) =>
  r
    ? {
        code: r.code,
        ...(r.ceiling ? { ceiling: { ...r.ceiling } } : {}),
        ...(r.sizeBytes !== undefined ? { sizeBytes: r.sizeBytes } : {}),
        message: { ...r.message },
      }
    : null;

export const uploadImportFilesRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/files",
  operationId: "uploadImportFiles",
  summary:
    "Uploads files to a batch (FR 3, FR 6, FR 7, FR 13): each is checked by content and stored as the original, or rejected on its own; all rejected — the first reason",
  access: WRITE,
  rateLimit: "upload",
  // The platform's stop on the raw stream: the batch's 50 files and 600 MiB (`BATCH_LIMITS.bytes`), plus the multipart framing. Received within `REQUEST_TIMEOUT_MS` (10 min): a 600 MiB batch assumes about 1 MiB/s (owner, 2026-12-12).
  upload: { maxFiles: BATCH_LIMITS.files, maxBytes: BATCH_LIMITS.bytes + 1024 * 1024 },
  request: { params: batchParams },
  problems: [
    "FILE_REJECTED",
    "FILE_TOO_LARGE",
    "BATCH_STATE_CONFLICT",
    "PAYLOAD_TOO_LARGE",
    "REQUEST_TIMEOUT",
  ],
  response: {
    status: 201,
    description: "The batch and what became of each file of this upload",
    schema: z.object({
      batch: batchSchema,
      files: z.array(fileSchema.extend({ rejection: rejectionSchema.nullable() })),
      /** Files the batch had no place for (BATCH_TOO_MANY_FILES, #582 item 7): no row, so no id, position or time. */
      refused: z.array(z.object({ fileName: z.string(), rejection: rejectionSchema })),
    }),
  },
  handler: async ({ params, upload }, ctx) => {
    owner(ctx);
    const { deps, originals, audit } = importSessionsServices(ctx);
    const { householdId, userId } = ctx.principal;
    if (!upload) throw new ApiProblem("INTERNAL");
    const run = routeTx(ctx);
    let handed;
    try {
      handed = await addFiles(deps, run, originals, { actorId: userId, householdId }, params.batchId, upload);
    } catch (error) {
      throw refusal(error);
    }
    await handOffNow(audit, householdId, handed.handOffs);
    const { batch, files, firstRejection } = handed.result;
    // FR 6: every file of this upload was rejected — the first one's reason, with its code (413 for a size, else 422).
    if (firstRejection)
      throw new ApiProblem(firstRejection.status === 413 ? "FILE_TOO_LARGE" : "FILE_REJECTED", {
        detail: firstRejection.message.en,
        extensions: {
          rejection: {
            code: firstRejection.code,
            ...(firstRejection.ceiling ? { ceiling: firstRejection.ceiling } : {}),
            ...(firstRejection.sizeBytes !== undefined ? { sizeBytes: firstRejection.sizeBytes } : {}),
          },
        },
      });
    const all = await run((tx) => tx.files(batch.id));
    return {
      batch: presentBatch(batch, all, ctx.principal),
      files: files.flatMap((o: FileOutcome) =>
        o.file ? [{ ...presentFile(o.file), rejection: present(o.rejection) }] : [],
      ),
      refused: files.flatMap((o: FileOutcome) =>
        !o.file && o.rejection ? [{ fileName: o.fileName, rejection: present(o.rejection)! }] : [],
      ),
    };
  },
});

export const cancelImportBatchRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/cancel",
  operationId: "cancelImportBatch",
  summary:
    "«Скасувати» (FR 12): the batch closes without writing anything; from any state before «застосовано»",
  access: WRITE,
  request: { params: batchParams },
  problems: ["BATCH_STATE_CONFLICT"],
  response: { status: 200, description: "The cancelled batch", schema: batchSchema },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { deps, audit } = importSessionsServices(ctx);
    const { householdId, userId } = ctx.principal;
    const run = routeTx(ctx);
    const { result, handOffs } = await guarded(() =>
      run((tx) => cancelBatch(deps, tx, userId, params.batchId)),
    );
    await handOffNow(audit, householdId, handOffs);
    return presentBatch(result, await run((tx) => tx.files(result.id)), ctx.principal);
  },
});

export const deleteImportBatchRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/import/batches/{batchId}",
  operationId: "deleteImportBatch",
  summary:
    "«Видалити» (FR 12, EC4): a batch with its originals; an applied one is rolled back first (409), then it may be deleted",
  access: WRITE,
  request: { params: batchParams },
  problems: ["BATCH_STATE_CONFLICT"],
  response: { status: 200, description: "Deleted", schema: z.object({ deleted: z.literal(true) }) },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { deps, originals, audit } = importSessionsServices(ctx);
    const { householdId, userId } = ctx.principal;
    const { handOffs } = await guarded(() =>
      deleteBatch(deps, routeTx(ctx), originals, householdId, userId, params.batchId),
    );
    await handOffNow(audit, householdId, handOffs);
    return { deleted: true as const };
  },
});

const fileParams = z.object({ batchId: z.uuid(), fileId: z.uuid() });

export const removeImportFileRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/import/batches/{batchId}/files/{fileId}",
  operationId: "removeImportFile",
  summary:
    "«Прибрати файл» (IMP-01@main-flows FR 10): one file leaves the batch before apply, with its original; the other files keep what they have",
  access: WRITE,
  request: { params: fileParams },
  problems: ["BATCH_STATE_CONFLICT"],
  response: { status: 200, description: "The batch without the file", schema: batchSchema },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { deps, originals, audit } = importSessionsServices(ctx);
    const { householdId, userId } = ctx.principal;
    const run = routeTx(ctx);
    const { result, handOffs } = await guarded(() =>
      removeImportFile(
        deps,
        <T>(work: (tx: ParseBatchesTx) => Promise<T>) => inSpace(ctx, (q) => work(batchesTx(q))),
        originals,
        { actorId: userId, householdId },
        params.batchId,
        params.fileId,
      ),
    );
    await handOffNow(audit, householdId, handOffs);
    return presentBatch(result, await run((tx) => tx.files(result.id)), ctx.principal);
  },
});

export const linkImportOriginalRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/files/{fileId}/link",
  operationId: "linkImportOriginal",
  summary:
    "A short signed link to an accepted file's original (FR 7): valid for at most 15 minutes, this space only",
  access: READ,
  request: { params: fileParams },
  response: {
    status: 200,
    description: "The link's token and when it expires",
    schema: z.object({ token: z.string(), expiresAt: z.string() }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { originals } = importSessionsServices(ctx);
    const { householdId } = ctx.principal;
    const link = await guarded(async () => {
      const fileId = await routeTx(ctx)((tx) => originalOf(tx, params.batchId, params.fileId));
      return originals.link(householdId, fileId);
    });
    return { token: link.token, expiresAt: link.expiresAt.toISOString() };
  },
});

export const openImportOriginalRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/originals/{token}",
  operationId: "openImportOriginal",
  summary:
    "Opens a signed link (FR 7): the original bytes, only as a download with `nosniff`; another space's — not found",
  access: READ,
  download: true,
  request: {
    params: z.object({
      token: z
        .string()
        .min(1)
        .max(256)
        .regex(/^[A-Za-z0-9._-]+$/),
    }),
  },
  response: { status: 200, description: "The original file, as a download", schema: DOWNLOAD_RESPONSE },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { originals } = importSessionsServices(ctx);
    return guarded(() => originals.open(ctx.principal.householdId, params.token));
  },
});

// ——— IMP-05@PoC part 2: decisions and the readiness to apply (FR 2, FR 4, FR 7, FR 10, FR 11) ———

const FLAG_CODES = Object.keys(FLAG_SEVERITY) as [BatchFlagCode, ...BatchFlagCode[]];
const row = z.number().int().min(1).max(1_000_000);
const fileId = z.uuid();
/**
 * ENG-08@engine FR 10: the parse of the file the person looked at; another one now is 409 BATCH_STATE_CONFLICT. Not
 * kept with the decision.
 */
const lookedAt = z.uuid().optional();
const ACCOUNT_KEY = /^(a\d{1,3}|own)$/;
const decisionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("row"), fileId, row, action: z.enum(ROW_ACTIONS) }),
  z.strictObject({
    kind: z.literal("reading"),
    fileId,
    row,
    value: z.string().regex(/^-?\d{1,80}(\.\d{1,30})?$/),
    applyToFile: z.boolean(),
  }),
  /**
   * IMP-05@main-flows FR 7: fields of a row typed by hand before the write; sent again, they replace the ones before;
   * `fields` null takes them back.
   */
  z.strictObject({
    kind: z.literal("row-fields"),
    fileId,
    row,
    fields: z
      .strictObject({
        date: z.string().max(10).optional(),
        /** What moves on the account, signed, as decimal text. */
        amount: z.string().max(50).optional(),
        currency: z.string().max(10).optional(),
        description: z.string().max(4000).optional(),
        counterparty: z.string().max(1000).optional(),
        fee: z.string().max(50).optional(),
      })
      .nullable(),
  }),
  z.strictObject({ kind: z.literal("date-order"), fileId, order: z.enum(DATE_ORDER_CHOICES) }),
  z.strictObject({
    kind: z.literal("group"),
    fileId: fileId.nullable(),
    group: z.enum(GROUPS),
    action: z.enum(GROUP_ACTIONS),
  }),
  z.strictObject({ kind: z.literal("flag"), fileId: fileId.nullable(), code: z.enum(FLAG_CODES) }),
  z.strictObject({ kind: z.literal("account"), fileId }),
  /**
   * IMP-08@main-flows FR 7: the currency of an account of a file as the person chose it; `currency` null only with
   * `multiCurrency`. Its rows are read in it; refused for an existing account in another currency.
   */
  z.strictObject({
    kind: z.literal("account-currency"),
    fileId,
    account: z.string().refine((v) => ACCOUNT_KEY.test(v), "Not an account key"),
    currency: z
      .string()
      .regex(/^[A-Z]{3,10}$/)
      .nullable(),
    multiCurrency: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("balance"),
    fileId,
    choice: z.enum(BALANCE_CHOICES),
    parseId: lookedAt,
  }),
  // IMP-15 FR 3: `account` is a key of the file's accounts (`a0`, `a1`…) or `own` (the only account of a file with no list); `accountId` only with «existing», `into` with «merge», `name`/`currency` with «create».
  z.strictObject({
    kind: z.literal("file-account"),
    fileId,
    // The pattern is not in the contract (ARC-07 FR 3: a changed pattern is incompatible); the server refuses other forms.
    account: z.string().refine((v) => ACCOUNT_KEY.test(v), "Not an account key"),
    action: z.enum(FILE_ACCOUNT_ACTIONS),
    accountId: z.uuid().optional(),
    into: z
      .string()
      .regex(/^a\d{1,3}$/)
      .optional(),
    /**
     * IMP-08@main-flows FR 21, the file's own account (`own`) with `merge`: the batch file whose own account this one
     * goes to — files of one account over different periods.
     */
    intoFile: z.uuid().optional(),
    /**
     * FR 7: the new name of a column of the wide format (at most 80 characters); IMP-08@main-flows FR 8: with
     * «create», the name the account is made under (required for a file's own account, `own`).
     */
    name: z.string().min(1).max(200).optional(),
    /** IMP-08@main-flows FR 8: with «create», the currency the account is made in; absent — the file's. */
    currency: z
      .string()
      .regex(/^[A-Z]{3,10}$/)
      .optional(),
    /**
     * IMP-08@main-flows FR 8, FIN-01@main-flows FR 2: with «create» or «existing», the balance for today, one figure per
     * currency of the account (decimal text in the currency's units; at most 10); the server refuses a repeated or
     * unknown currency and more decimals than the currency has.
     */
    balances: z
      .array(
        z.strictObject({
          currency: z.string().regex(/^[A-Z]{3,10}$/),
          amount: z.string().min(1).max(32),
        }),
      )
      .max(10)
      .optional(),
    /**
     * IMP-02@main-flows FR 3, AC3 (G14 part 2): with «existing», the currencies of the file the apply adds to the account
     * as wallets («+ додати ще валюту»); at most 20 codes; the server refuses a code the file does not have.
     */
    addCurrencies: z
      .array(z.string().regex(/^[A-Z]{3,10}$/))
      .max(ADD_CURRENCIES_MAX)
      .optional(),
    /**
     * IMP-08@main-flows FR 21, only with «create» on the file's own account (`own`) and no `intoFile`: the screen saved
     * its default, the person did not answer; an offer to join the file is made again.
     */
    byDefault: z.literal(true).optional(),
  }),
  /**
   * IMP-05@main-flows: an empty amount of the file's rows is taken from the column `column` (one the preview offers), in
   * `currency`; both null — the choice is taken back.
   */
  z.strictObject({
    kind: z.literal("fill-amount"),
    fileId,
    column: z.number().int().min(1).max(1000).nullable(),
    currency: z
      .string()
      .regex(/^[A-Z]{3,10}$/)
      .nullable(),
  }),
  /**
   * ENG-07@engine FR 14: «Я переглянув рядки». Only for a file whose readiness asks for it (`review-rows`) and with no
   * field left open (`engine-fields`); any new reading of the file drops it.
   */
  z.strictObject({ kind: z.literal("rows-reviewed"), fileId, parseId: lookedAt }),
  /** IMP-15 FR 7: «Підтвердити рахунки» of a file in the wide format. */
  z.strictObject({ kind: z.literal("file-accounts-confirm"), fileId }),
  /**
   * IMP-08@main-flows FR 9, FR 10: a category the file's rows name (`value`, as the file prints it): «Створити категорію»
   * (`create`; made by the apply, never before) in the space's group `groupId` or in the new group `newGroup` (exactly
   * one of the two), under `name` (absent — the value), or «Пропустити» (`skip`).
   */
  z.strictObject({
    kind: z.literal("file-category"),
    fileId,
    value: z.string().min(1).max(60),
    action: z.enum(FILE_CATEGORY_ACTIONS),
    name: z.string().min(1).max(200).optional(),
    groupId: z.uuid().optional(),
    newGroup: z
      .strictObject({ name: z.string().min(1).max(200), type: z.enum(["expense", "income"]) })
      .optional(),
    /** With `map` (G15 part 1): the category of the space the label goes to. */
    categoryId: z.uuid().optional(),
  }),
  /** IMP-08@main-flows FR 9, FR 10 (G15 part 1): «Імпортувати без категорій» (`none`) or the transfer back (`carry`). */
  z.strictObject({ kind: z.literal("file-categories"), fileId, mode: z.enum(FILE_CATEGORIES_MODES) }),
]);
/** The decisions as sent (ARC-07 FR 3): a later release may add a kind; the request keeps its fixed list. */
const decisionOutSchema = z.discriminatedUnion(
  "kind",
  decisionSchema.options.map((o) => {
    const shape: Record<string, z.ZodType> = { ...o.shape };
    // The request's own, never a stored decision's.
    delete shape.parseId;
    return z.strictObject({ ...shape, kind: o.shape.kind.meta({ "x-extensible-enum": true }) });
  }) as unknown as typeof decisionSchema.options,
);
const decidedSchema = z.object({
  decision: decisionOutSchema,
  decidedAt: z.string(),
});

/** A stored decision as sent (the reading's separator is the server's own). */
function presentDecided(d: Decided): z.input<typeof decidedSchema> {
  // IMP-08@main-flows FR 8 (#2379), ENG-08@engine FR 4: `heldCurrency` and `regrouped` are the server's own.
  let { decision } = d;
  if (decision.kind === "file-account") {
    decision = { ...decision };
    Reflect.deleteProperty(decision, "heldCurrency");
    Reflect.deleteProperty(decision, "regrouped");
  }
  const sent =
    decision.kind === "reading"
      ? {
          kind: decision.kind,
          fileId: decision.fileId,
          row: decision.row,
          value: decision.value,
          applyToFile: decision.applyToFile,
        }
      : decision.kind === "fill-amount"
        ? {
            kind: decision.kind,
            fileId: decision.fileId,
            column: decision.column,
            currency: decision.currency,
          }
        : decision.kind === "file-account" && (decision.balances || decision.addCurrencies)
          ? ({
              ...decision,
              ...(decision.balances ? { balances: decision.balances.map((b) => ({ ...b })) } : {}),
              ...(decision.addCurrencies ? { addCurrencies: [...decision.addCurrencies] } : {}),
            } as z.input<typeof decidedSchema>["decision"])
          : (decision as z.input<typeof decidedSchema>["decision"]);
  return { decision: sent, decidedAt: d.decidedAt.toISOString() };
}

const decisionsResponse = z.object({
  version: z.number().int(),
  decisions: z.array(decidedSchema),
  /** GET: the cursor of the next page; null on the last page (and always on POST). */
  nextCursor: z.string().nullable(),
});
const decisionCursor = z.object({ s: z.string().min(3).max(120) });

export const decideImportBatchRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/decisions",
  operationId: "decideImportBatch",
  summary:
    "Decisions on a parsed batch (IMP-05 FR 10): rows, groups, readings, flags, the account and the balance choice; all or none; each replaces the one before until the batch is applied",
  access: WRITE,
  bodyLimitBytes: 64 * 1024,
  request: {
    params: batchParams,
    body: z.strictObject({ decisions: z.array(decisionSchema).min(1).max(DECISIONS_PER_REQUEST) }),
  },
  problems: ["BATCH_STATE_CONFLICT", "READING_TOO_PRECISE", "IMPORT_DECISION_INVALID"],
  response: {
    status: 200,
    description: "This request's decisions as stored (at most 200)",
    schema: decisionsResponse,
  },
  handler: async ({ params, body }, ctx) => {
    owner(ctx);
    const { deps, audit, parse } = importSessionsServices(ctx);
    const { householdId, userId } = ctx.principal;
    // IMP-15 FR 3: every account id that arrives from the client must be an open account of this space (another
    // space's, an unknown and a closed one are one answer) — before anything is stored.
    const currencies = new Map<string, string | null>();
    const kinds = new Map<string, string>();
    for (const [i, d] of body.decisions.entries()) {
      if (d.kind !== "file-account" || d.action !== "existing" || d.accountId === undefined) continue;
      if (!parse) throw new ApiProblem("INTERNAL");
      const account = await parse.accounts.postingAccount(householdId, d.accountId);
      if (account?.status !== "active") throw refusal(new DecisionRefused("UNKNOWN_ACCOUNT", i));
      // IMP-08@main-flows FR 8: the currency a file without one of its own is read in, when the account has one.
      const held = new Set(account.subaccounts.map((s) => s.currency));
      currencies.set(d.accountId.toLowerCase(), held.size === 1 ? [...held][0]! : null);
      kinds.set(d.accountId.toLowerCase(), account.kind);
    }
    // IMP-15@main-flows FR 4 (owner decision 2026-12-18, «5. в»): the last 4 characters of the IBAN of each account the
    // person picks, and of the one pinned to its import setting; compared in `checkDecision`, never stored or logged.
    const tails = new Map<string, AccountIbanTails>();
    for (const d of body.decisions) {
      if (d.kind !== "file-account" || d.action !== "existing" || d.accountId === undefined) continue;
      const id = d.accountId.toLowerCase();
      if (parse?.ibanTails && !tails.has(id)) tails.set(id, await parse.ibanTails.tails(householdId, id));
    }
    // IMP-08@main-flows FR 8: «Створити рахунок» also needs the space's `accounts.manual` (403 / 402), and so does a
    // balance for today (FIN-01 FR 2: POST /v1/accounts/{id}/opening-balance is behind the same flag and feature), and so
    // does «+ додати ще валюту» (IMP-02@main-flows FR 3: the same action as POST /v1/accounts/{id}/wallets).
    if (
      body.decisions.some(
        (d) =>
          d.kind === "file-account" &&
          (d.action === "create" || (d.balances?.length ?? 0) > 0 || (d.addCurrencies?.length ?? 0) > 0),
      )
    ) {
      const gate = importSessionsServices(ctx).accountCreation;
      if (!gate) throw new ApiProblem("INTERNAL");
      await gate.require(householdId, ctx.principal);
    }
    // IMP-08@main-flows FR 9: «Створити категорію» needs the space's `categories.tree` (403 / 402), and its group must be a
    // group of this space (another space's, an unknown and a service group are one answer) — before anything is stored.
    if (body.decisions.some((d) => d.kind === "file-category" && d.action === "create")) {
      const gate = importSessionsServices(ctx).categoryCreation;
      if (!gate) throw new ApiProblem("INTERNAL");
      await gate.require(householdId);
      for (const [i, d] of body.decisions.entries()) {
        if (d.kind !== "file-category" || d.action !== "create" || d.groupId === undefined) continue;
        const categories = importSessionsServices(ctx).apply?.categories;
        if (!categories) throw new ApiProblem("INTERNAL");
        if (!(await categories.groupUsable(householdId, d.groupId)))
          throw refusal(new DecisionRefused("CATEGORY_INVALID", i));
      }
    }
    // G15 part 1: «зіставити з наявною» — the category must be one of this space (another space's, an unknown, a merged
    // away one and the balance adjustment are one answer), before anything is stored.
    const mapped = body.decisions.flatMap((d, i) =>
      d.kind === "file-category" && d.action === "map" && d.categoryId !== undefined
        ? [{ i, id: d.categoryId.toLowerCase() }]
        : [],
    );
    if (mapped.length > 0) {
      const categories = importSessionsServices(ctx).apply?.categories;
      if (!categories) throw new ApiProblem("INTERNAL");
      const own = new Set(
        (await categories.match(householdId, [], [...new Set(mapped.map((m) => m.id))])).named.map(
          (n) => n.id,
        ),
      );
      for (const m of mapped) if (!own.has(m.id)) throw refusal(new DecisionRefused("CATEGORY_INVALID", m.i));
    }
    // IMP-08@main-flows FR 7: the currencies of the existing accounts a currency choice goes to — theirs win.
    const wallets = await walletsOfTargets(ctx, params.batchId, body.decisions as DecisionInput[]);
    const { result, handOffs, version } = await guarded(() =>
      inSpace(ctx, async (q) => {
        const tx = batchesTx(q);
        // IMP-05 FR 10: the files whose account came from their own decision, before this request replaces it.
        const bound = await ownBoundFiles(tx, params.batchId, await tx.reviews(params.batchId));
        // ENG-05@engine FR 10: what the engine was told of a file, by the decisions before this request replaces them.
        // ENG-08@engine FR 16: the flag asked once for the whole request.
        const pinned = parse?.reparse ? await pinEngine(parse.reparse, householdId) : undefined;
        const on = !!(await pinned?.newEngine(householdId));
        const engine = on
          ? { ports: pinned!, householdId, before: await tx.decisions(params.batchId) }
          : undefined;
        // IMP-01 FR 11: a row the checks do not list (no amount) is left out by what the parse holds.
        const eventRows = await eventRowsOf(
          tx,
          (purpose, sealed) => {
            if (!parse) throw new ApiProblem("INTERNAL");
            return parse.keys.openBytes(householdId, purpose, sealed);
          },
          params.batchId,
          body.decisions as DecisionInput[],
        );
        const handed = await decide(
          deps,
          tx,
          userId,
          params.batchId,
          body.decisions as DecisionInput[],
          tails,
          currencies,
          wallets,
          eventRows,
          () => Promise.resolve(on),
        );
        // IMP-08@main-flows FR 7: a file bound to a card or a loan here is read again for it (the debt's sign).
        const again = await rereadForKind(
          deps,
          tx,
          userId,
          params.batchId,
          body.decisions as DecisionInput[],
          kinds,
          bound,
          engine,
        );
        return {
          ...handed,
          handOffs: [...handed.handOffs, ...again],
          version: (await tx.findBatch(params.batchId))!.version,
        };
      }),
    );
    await handOffNow(audit, householdId, handOffs);
    return { version, decisions: result.map(presentDecided), nextCursor: null };
  },
});

export const listImportCreatedAccountsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/created-accounts",
  operationId: "listImportCreatedAccounts",
  summary:
    "IMP-08@main-flows FR 8, IMP-16@main-flows FR 3: the accounts the batch's apply made from its files' data («створено цим пакетом»), at most 500; another space's batch is not found",
  access: READ,
  request: { params: batchParams },
  response: {
    status: 200,
    description: "The accounts the batch made, in the order of file and account key",
    schema: z.object({
      accounts: z.array(
        z.object({
          fileId: z.uuid(),
          /** The account's key in the file (`a0`…), or `own`. */
          account: z.string(),
          accountId: z.uuid(),
          createdAt: z.string(),
        }),
      ),
    }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    importSessionsServices(ctx);
    return guarded(() =>
      inSpace(ctx, async (q) => {
        const tx = applyTx(q);
        if (!(await tx.findBatch(params.batchId))) throw new BatchNotFoundError();
        const rows = await tx.createdAccounts(params.batchId, CREATED_ACCOUNTS_MAX);
        return {
          accounts: rows.map((r) => ({
            fileId: r.fileId,
            account: r.key,
            accountId: r.accountId,
            createdAt: r.createdAt.toISOString(),
          })),
        };
      }),
    );
  },
});

export const listImportCreatedCategoriesRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/created-categories",
  operationId: "listImportCreatedCategories",
  summary:
    "IMP-08@main-flows FR 9, IMP-16@main-flows FR 3: the categories the batch's apply made from its files' category columns («створено цим пакетом»), at most 500; another space's batch is not found",
  access: READ,
  request: { params: batchParams },
  response: {
    status: 200,
    description: "The categories the batch made, in the order of file and label key",
    schema: z.object({
      categories: z.array(
        z.object({
          fileId: z.uuid(),
          categoryId: z.uuid(),
          groupId: z.uuid(),
          /** True — the batch made the group too (a new one). */
          groupMade: z.boolean(),
          createdAt: z.string(),
        }),
      ),
    }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    importSessionsServices(ctx);
    return guarded(() =>
      inSpace(ctx, async (q) => {
        const tx = applyTx(q);
        if (!(await tx.findBatch(params.batchId))) throw new BatchNotFoundError();
        const rows = await tx.createdCategories(params.batchId, CREATED_CATEGORIES_MAX);
        return {
          categories: rows.map((r) => ({
            fileId: r.fileId,
            categoryId: r.categoryId,
            groupId: r.groupId,
            groupMade: r.groupMade,
            createdAt: r.createdAt.toISOString(),
          })),
        };
      }),
    );
  },
});

export const listImportDecisionsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/decisions",
  operationId: "listImportDecisions",
  summary: "The batch's decisions (IMP-05 FR 10), a page at a time by slot",
  access: READ,
  // Paged with pageQuery (≤ 100 a page); the answer keeps `decisions` and the batch's `version` beside the cursor.
  request: { params: batchParams, query: pageQuery },
  response: { status: 200, description: "A page of the batch's decisions", schema: decisionsResponse },
  handler: async ({ params, query }, ctx) => {
    owner(ctx);
    importSessionsServices(ctx);
    const after = query.cursor ? decodeCursor(query.cursor, decisionCursor).s : undefined;
    return guarded(() =>
      inSpace(ctx, async (q) => {
        const tx = batchesTx(q);
        const rows = await decisionsOf(tx, params.batchId, {
          limit: query.limit + 1,
          ...(after !== undefined ? { after } : {}),
        });
        const page = rows.slice(0, query.limit);
        return {
          version: (await tx.findBatch(params.batchId))!.version,
          decisions: page.map(presentDecided),
          nextCursor: rows.length > query.limit ? encodeCursor({ s: page.at(-1)!.slot }) : null,
        };
      }),
    );
  },
});

const rowsLeft = { fileId: z.uuid(), rows: z.array(z.number().int()), count: z.number().int() };
const message = z.object({ uk: z.string(), en: z.string() });
const flagSchema = z.object({
  code: z.enum(FLAG_CODES),
  severity: z.enum(["block", "review"]),
  difference: z.string().optional(),
  check: z.string().optional(),
  count: z.number().int().optional(),
  positive: z.number().int().optional(),
  negative: z.number().int().optional(),
  /** `checksum-mismatch` (FR 2, AC1): «Застосувати й оновити залишок до виписки» or «… без оновлення залишку». */
  choices: z.array(z.enum(BALANCE_CHOICES)).optional(),
  /** IMP-15@main-flows FR 4: the accounts of a file with several whose own reconciliation does not agree — the batch waits for them. */
  accounts: z
    .array(
      z.object({
        /** The account's key in the file (`a0`…). */
        key: z.string(),
        /** The name the file's accounts step shows (numbers masked). */
        name: z.string(),
        /** Printed balance less the expected one, at the first broken link. */
        difference: z.string(),
        /** The file's row where the chain first breaks, from 1. */
        row: z.number().int(),
        breaks: z.number().int(),
      }),
    )
    .optional(),
});
const refusalSchema = z.discriminatedUnion("code", [
  z.object({
    code: z.literal("confirm-account").meta({ "x-extensible-enum": true }),
    message,
    files: z.array(
      z.object({
        fileId: z.uuid(),
        /** The file has no account yet: one is chosen for it first. */
        missing: z.boolean(),
        /** Masked to the last 4 characters. */
        reasons: z.array(
          z.object({ kind: z.enum(["iban", "card", "currency"]), file: z.string(), account: z.string() }),
        ),
        suggestedAccountId: z.uuid().nullable(),
      }),
    ),
  }),
  z.object({
    code: z.literal("clarifications").meta({ "x-extensible-enum": true }),
    message,
    files: z.array(z.object({ ...rowsLeft, dateOrder: z.boolean() })),
  }),
  z.object({
    code: z.literal("review-rows").meta({ "x-extensible-enum": true }),
    message,
    files: z.array(
      z.object({
        ...rowsLeft,
        /** Why the look is asked: a code of the reading (`check-failed`, `unrecognised`, `marks`, …). */
        reason: z.string().optional(),
      }),
    ),
  }),
  z.object({
    code: z.literal("flags").meta({ "x-extensible-enum": true }),
    message,
    files: z.array(z.object({ fileId: z.uuid(), flags: z.array(flagSchema) })),
  }),
  z.object({
    code: z.literal("file-accounts"),
    message,
    files: z.array(
      z.object({
        fileId: z.uuid(),
        /** The keys of the file's accounts with no decision (`a0`…). */
        accounts: z.array(z.string()),
        /** The columns of the wide format: confirmed by the step of their own, not by a decision. */
        wide: z.boolean(),
        /** The file's open flags, as in the «flags» refusal (kept so the readiness response's `files[]` stays compatible). */
        flags: z.array(flagSchema),
      }),
    ),
  }),
  /** ENG-08@engine FR 8: open fields that change an amount, date, sign, currency, account or the number of rows. */
  z.object({
    code: z.literal("engine-fields").meta({ "x-extensible-enum": true }),
    message,
    files: z.array(
      z.object({
        fileId: z.uuid(),
        fields: z.array(z.object({ field: z.string(), table: z.number().int().nullable() })),
        /** The file's open flags, as in the «flags» refusal: a new variant keeps the fields of `files[]` (ARC-07). */
        flags: z.array(flagSchema),
      }),
    ),
  }),
]);

const presentRefusal = (r: Refusal) =>
  ({ ...r, message: { ...READINESS_MESSAGES[r.code] } }) as z.input<typeof refusalSchema>;

export const importBatchReadinessRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/readiness",
  operationId: "getImportBatchReadiness",
  summary:
    "Whether the batch may be applied (IMP-05 FR 11): each refusal with its explanation — «Підтвердіть рахунок», «Розбіжність підсумків» and, for a file the new engine read, «Підтвердьте, як читати файл» and «Я переглянув рядки» block (IMP-05@engine FR 2); every other question has the system's chosen variant; ready with no decision when everything agrees",
  access: READ,
  request: { params: batchParams },
  problems: ["BATCH_STATE_CONFLICT"],
  response: {
    status: 200,
    description: "The readiness and the balance choice of each file",
    schema: z.object({
      ready: z.boolean(),
      refusals: z.array(refusalSchema),
      codes: z.array(z.enum(READINESS_CODES).meta({ "x-extensible-enum": true })),
      /**
       * ENG-08@engine FR 16: present — files the new engine read while the space is no longer on it; the batch is not
       * ready (`ready` false) until they are read again or left out.
       */
      readAgain: z
        .object({
          code: z.literal(READ_AGAIN).meta({ "x-extensible-enum": true }),
          message,
          files: z.array(z.object({ fileId: z.uuid() })),
        })
        .optional(),
      files: z.array(
        z.object({
          fileId: z.uuid(),
          /** FR 2: null — the figures agree, no choice was needed. */
          balance: z.enum(BALANCE_CHOICES).nullable(),
          /** IMP-17 FR 2: of a file whose balance differs, answered or not, the choices a decision is taken with. */
          balanceChoices: z.array(z.enum(BALANCE_CHOICES)).optional(),
          /** IMP-17@engine: operations seem to be missing, so nothing was asked: what the server does with the balance. */
          balanceAuto: z.enum(["update", "keep", "keep-newer"]).optional(),
          /** IMP-05@main-flows FR 6: what the system answered because no person did, by kind (no question blocks). */
          system: z.object({
            reading: z.number().int(),
            "date-order": z.number().int(),
            sign: z.number().int(),
            flag: z.number().int(),
          }),
          /** The flags with no answer yet (they do not block the apply). */
          openFlags: z.array(z.string()),
          /** IMP-17@main-flows (owner decision 2026-12-18, «6. в»): accounts of a file with several whose balance differs; a warning only, nothing blocks. */
          balanceWarnings: z.array(
            z.object({
              key: z.string(),
              name: z.string(),
              difference: z.string(),
              row: z.number().int(),
              breaks: z.number().int(),
            }),
          ),
          history: z.object({
            status: z.enum(["continuous", "gap", "overlap", "unknown"]),
            range: z.object({ from: z.string(), to: z.string() }).nullable(),
            previousClosing: z.string().nullable(),
            newOpening: z.string().nullable(),
            difference: z.string().nullable(),
            currency: z.string().nullable(),
          }),
        }),
      ),
    }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const engineOn = engineFlagOf(importSessionsServices(ctx), ctx.principal.householdId);
    const { r, stale } = await guarded(() =>
      inSpace(ctx, async (q) => {
        const tx = batchesTx(q);
        const r = await readinessOf(tx, params.batchId);
        const batch = (await tx.findBatch(params.batchId))!;
        return { r, stale: await filesToReadAgain(tx, batch, engineOn) };
      }),
    );
    const history = new Map(r.reviews.map((v) => [v.batchFileId, v.history]));
    // IMP-17@engine: asked of the accounts module outside this module's transaction, only for files that need it.
    const accounts = importSessionsServices(ctx).apply?.cleanup?.accounts;
    const states = await balanceStates(
      r.files,
      accounts &&
        ((accountId, currency) => accounts.statementState(ctx.principal.householdId, accountId, currency)),
    );
    const files = states.size === 0 ? r.files : r.knowing(states).files;
    return {
      ready: r.ready && stale.size === 0,
      ...(stale.size > 0
        ? {
            readAgain: {
              code: READ_AGAIN as typeof READ_AGAIN,
              message: { ...READ_AGAIN_MESSAGE },
              files: [...stale].map((fileId) => ({ fileId })),
            },
          }
        : {}),
      refusals: r.refusals.map(presentRefusal),
      codes: r.refusals.map((x) => x.code),
      files: files.map((f) => ({
        fileId: f.fileId,
        balance: f.balance,
        ...(f.balanceAuto ? { balanceAuto: f.balanceAuto } : {}),
        ...(f.balanceChoices ? { balanceChoices: [...f.balanceChoices] } : {}),
        system: f.system ?? { reading: 0, "date-order": 0, sign: 0, flag: 0 },
        openFlags: [...(f.openFlags ?? [])],
        balanceWarnings: (f.balanceWarnings ?? []).map((w) => ({ ...w })),
        history: { ...history.get(f.fileId)! },
      })),
    };
  },
});

/** The currencies of each account of the space by lower-case id; an unknown or another space's one has none. */
export async function walletsOf(
  ctx: ProtectedContext,
  accountIds: readonly (string | null)[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const out = new Map<string, readonly string[]>();
  const ids = [...new Set(accountIds.flatMap((id) => (id === null ? [] : [id.toLowerCase()])))];
  if (ids.length === 0) return out;
  const { parse } = importSessionsServices(ctx);
  if (!parse) throw new ApiProblem("INTERNAL");
  for (const id of ids) {
    const account = await parse.accounts.postingAccount(ctx.principal.householdId, id);
    if (account) out.set(id, [...new Set(account.subaccounts.map((s) => s.currency))]);
  }
  return out;
}

async function walletsOfTargets(
  ctx: ProtectedContext,
  batchId: string,
  inputs: readonly DecisionInput[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  if (!inputs.some((d) => d.kind === "account-currency")) return new Map();
  const ids = await guarded(() =>
    inSpace(ctx, async (q) => {
      const tx = batchesTx(q);
      if (!(await tx.findBatch(batchId))) throw new BatchNotFoundError();
      const reviews = await tx.reviews(batchId);
      const all = [
        ...(await tx.decisions(batchId)).map((d) => d.decision),
        ...(inputs as Decided["decision"][]),
      ];
      return inputs.flatMap((d) => {
        if (d.kind !== "account-currency") return [];
        const review = reviews.find((r) => r.batchFileId === d.fileId);
        return review ? [existingAccountOf(all, review, d.account)] : [];
      });
    }),
  );
  return walletsOf(ctx, ids);
}

const mutableHints = <
  T extends {
    readonly currencyHints?: readonly string[];
    readonly currencyHintsShown?: readonly string[];
    readonly purchaseCurrencies?: readonly { readonly currency: string; readonly count: number }[];
  },
>({
  currencyHints,
  currencyHintsShown,
  purchaseCurrencies,
  ...rest
}: T) => ({
  ...rest,
  ...(currencyHints && { currencyHints: [...currencyHints] }),
  ...(currencyHintsShown && { currencyHintsShown: [...currencyHintsShown] }),
  ...(purchaseCurrencies && { purchaseCurrencies: purchaseCurrencies.map((p) => ({ ...p })) }),
});

/** Exported for the tests that check the step's rows against the route (IMP-02@main-flows FR 3). */
export const accountRowSchema = z.object({
  parts: z.array(z.object({ fileId: z.uuid(), key: z.string().nullable() })),
  name: z.string().nullable(),
  /** «колонка» for an account column and for the columns of the wide format (AC7); «виписка» — a file's own account. */
  source: z.enum(["column", "sheet", "block", "statement"]),
  currency: z.string().nullable(),
  /** IMP-02@main-flows FR 1, FR 3 (G14): every currency the account's rows print, sorted; [] — not known. */
  currencies: z.array(z.string()).max(ADD_CURRENCIES_MAX),
  period: z.object({ from: z.string(), to: z.string() }).nullable(),
  rowCount: z.number().int().nullable(),
  decision: z.enum(FILE_ACCOUNT_ACTIONS).meta({ "x-extensible-enum": true }).nullable(),
  accountId: z.uuid().nullable(),
  into: z.string().nullable(),
  awaitsConfirmation: z.boolean(),
  /** IMP-08@main-flows FR 8: the balance for today the person gave («create» / «existing»), by currency; empty — none. */
  balances: z.array(z.object({ currency: z.string(), amount: z.string() })),
  /** IMP-02@main-flows FR 3, AC3 (G14 part 2): with «Це мій наявний», the currencies chosen to be added to the account; empty — none. */
  addCurrencies: z.array(z.string()).max(ADD_CURRENCIES_MAX),
  /**
   * IMP-08@main-flows FR 8: the balance the file itself prints at the end of its statement, offered as the balance for
   * today (with where it comes from and its date); null — the file prints none, or the account is one of several.
   */
  suggestedBalance: z
    .object({
      amount: z.string(),
      currency: z.string(),
      source: z.enum(["statement"]).meta({ "x-extensible-enum": true }),
      date: z.string(),
    })
    .nullable(),
  /** IMP-08@main-flows FR 8: true only where the file was read and states no balance at all. */
  balanceAbsent: z.boolean(),
  /** The rows added to this account by «Додати до іншого…» from other accounts of the file (included in `rowCount`). */
  mergedRows: z.number().int(),
  /** The accounts «Додати до іншого…» put into this one (their keys, in the file's order). */
  mergedFrom: z.array(z.string()),
  /**
   * IMP-08@main-flows FR 7 (G3 part 3): the space's accounts a new card number of this row may be the re-issue of, at most
   * 5; offered as «Це мій наявний» — the default stays «Створити рахунок».
   */
  reissuedOf: z.array(z.uuid()).max(5),
  /** The account's balance is incomplete: it will be made or taken and has no balance for today yet (FR 8). */
  balanceMissing: z.boolean(),
  /**
   * IMP-04@main-flows FR 3: the space's account the same table's rows of this account went to on its last import (told
   * by the rows' fingerprints); the step's default «Це мій наявний». Null — a new table, or none found.
   */
  previousAccountId: z.uuid().nullable(),
  /**
   * IMP-08@main-flows FR 7: the space's account this row is offered and why; `sure` false — a guess to check. Null —
   * none, or two reasons speak for different accounts. Never a closed account or one in another currency.
   */
  proposed: z
    .object({
      accountId: z.uuid(),
      sure: z.boolean(),
      /**
       * «earlier-import» — the same table's rows went there before; «number» — the account's number; «operations» —
       * `matched` of `checked` sampled operations are already there; «balance» — the statement of `date` ends with this
       * file's opening balance; «only-bank» — the bank's one fitting account.
       */
      reasons: z.array(
        z.object({
          kind: z.enum(PROPOSAL_KINDS).meta({ "x-extensible-enum": true }),
          matched: z.number().int().optional(),
          checked: z.number().int().optional(),
          date: z.string().optional(),
        }),
      ),
    })
    .nullable(),
  /**
   * IMP-08@main-flows FR 7: how `currency` was read — with it, `multiCurrency` and the column the reading came from.
   * «unknown» — nothing names a currency: the person says it. All absent — the row's file has no stored rows.
   */
  multiCurrency: z.boolean().optional(),
  currencyBasis: z.enum(CURRENCY_BASES).meta({ "x-extensible-enum": true }).optional(),
  currencyBasisColumn: z.string().nullable().optional(),
  /**
   * ENG-05@engine FR 2, FR 3: with «unknown», the currencies to offer first, the likelier first: what signs, names and
   * formats in the file show, and the codes the names of the sum columns print. None is proven. Absent — there are none.
   */
  currencyHints: z.array(z.string()).optional(),
  /** Those of `currencyHints` no column's name prints as a code: a sign may stand for several currencies. */
  currencyHintsShown: z.array(z.string()).optional(),
  /**
   * ENG-05@engine FR 3: the name of the column that prints the one hint, shown and account numbers masked. Absent when
   * the file shows another currency too, or shows the one only by a sign: nothing is selected beforehand then.
   */
  currencyHintColumn: z.string().optional(),
  /** Rows per currency of a purchase column, of a file of one account; absent — the file has none. */
  purchaseCurrencies: z.array(z.object({ currency: z.string(), count: z.number().int() })).optional(),
  /**
   * IMP-08@main-flows FR 21: set on one row of several files of one account (`parts`): «proven» — the balances agree at
   * every border; «offered» — the person joined them though something is not proven (`reasons`). `gaps`: days between
   * the files' periods which none of them covers.
   */
  joined: z
    .object({
      status: z.enum(["proven", "offered"]),
      reasons: z.array(z.enum(JOIN_REASONS)).meta({ "x-extensible-enum": true }),
      gaps: z.array(z.object({ from: z.string(), to: z.string() })),
    })
    .nullable(),
  /**
   * IMP-08@main-flows FR 21: these files (in the order of their periods) look like one account but are not joined by
   * themselves, for `reasons`; on every row of them; null — no offer.
   */
  offer: z
    .object({
      fileIds: z.array(z.uuid()),
      reasons: z.array(z.enum(JOIN_REASONS)).meta({ "x-extensible-enum": true }),
    })
    .nullable(),
  /** IMP-08@main-flows FR 21: a name for the account to be made, from the file's bank, number and currency; or null. */
  suggestedName: z.string().nullable(),
});

const accountCountsSchema = z.object({
  /** Rows of the step (one per account value; the same space account of several files is one). */
  accounts: z.number().int(),
  create: z.number().int(),
  existing: z.number().int(),
  merge: z.number().int(),
  skip: z.number().int(),
  /** Rows with no decision yet. */
  undecided: z.number().int(),
  /** Accounts to be made or taken that have no balance for today. */
  lackingFigure: z.number().int(),
  /** Rows of the step's accounts that wait for «Підтвердити рахунки» (the wide format). */
  awaitingConfirmation: z.number().int(),
});

/** IMP-08@main-flows FR 7: the space's accounts the rows may be offered, with the currencies of those named. */
async function spaceAccounts(
  parse: ParseServices | undefined,
  householdId: string,
  reviews: readonly FileReview[],
): Promise<SpaceAccounts> {
  const candidates = (await parse?.candidates?.candidates(householdId)) ?? [];
  const currencies = new Map<string, readonly string[]>();
  for (const id of namedAccounts(reviews, candidates)) {
    const account = await parse!.accounts.postingAccount(householdId, id);
    if (account?.status === "active")
      currencies.set(
        id,
        account.subaccounts.map((s) => s.currency),
      );
  }
  return { candidates, currencies };
}

const proposedField = (p: ReturnType<typeof proposalOfRow>) =>
  p && { ...p, reasons: p.reasons.map((x) => ({ ...x })) };

export const listImportAccountsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/accounts",
  operationId: "listImportBatchAccounts",
  summary:
    "The rows of the «Рахунки» step (IMP-15 FR 2, FR 3): each account of each file with its source (колонка, аркуш, блок, виписка), currency, period, row count and decision; the same account of several files is one row",
  access: READ,
  request: { params: batchParams },
  problems: ["BATCH_STATE_CONFLICT"],
  response: {
    status: 200,
    description: "The step's rows",
    schema: z.object({ accounts: z.array(accountRowSchema), counts: accountCountsSchema }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const open = opener(ctx);
    const { r, reviews, decisions, readings } = await guarded(() =>
      inSpace(ctx, async (q) => {
        const tx = applyTx(q);
        const { reviews } = await readinessOf(tx, params.batchId);
        // FR 21: the form of each file, as its parse recorded it (no file's rows are read).
        const forms = formsOf(await tx.parses(params.batchId));
        const decisions = await tx.decisions(params.batchId);
        const r = accountRows(reviews, decisions, forms);
        const readings = await currencyReadings(tx, open, params.batchId, r, decisions);
        return { r, reviews, decisions, readings };
      }),
    );
    const wallets = await walletsOf(
      ctx,
      r.map((a) => a.accountId),
    );
    const { parse } = importSessionsServices(ctx);
    const space = await spaceAccounts(parse, ctx.principal.householdId, reviews);
    return {
      accounts: r.map((a) => ({
        ...a,
        ...mutableHints(currencyFieldsOf(a, readings, wallets)),
        parts: a.parts.map((p) => ({ ...p })),
        currencies: [...a.currencies],
        balances: a.balances.map((b) => ({ ...b })),
        addCurrencies: [...a.addCurrencies],
        mergedFrom: [...a.mergedFrom],
        reissuedOf: [...a.reissuedOf],
        joined: a.joined && {
          status: a.joined.status,
          reasons: [...a.joined.reasons],
          gaps: a.joined.gaps.map((g) => ({ ...g })),
        },
        offer: a.offer && { fileIds: [...a.offer.fileIds], reasons: [...a.offer.reasons] },
        proposed: proposedField(proposalOfRow(a, reviews, decisions, space)),
      })),
      counts: accountRowCounts(r),
    };
  },
});

// ——— The parse step (IMP-01@PoC FR 5, FR 6, FR 10, FR 15; IMP-19@PoC FR 4, FR 5; IMP-05@PoC FR 3) ———

const parseRequestSchema = z.strictObject({
  fileId: z.uuid(),
  /**
   * The recipe to parse the file with; omitted — the one asked for the file's previous parse; none — the space's recipe
   * made for the file's format, if any (IMP-06 FR 7); null — clears the choice.
   */
  recipeId: z.uuid().nullable().optional(),
  /**
   * The account the file is for (FR 1); omitted — that of the file's previous parse; none — chosen later («Підтвердіть
   * рахунок»); null — clears it.
   */
  accountId: z.uuid().nullable().optional(),
  /**
   * BUD-21 FR 2, IMP-08 FR 17 (row 243): «Імпортувати як виписку» for a file that looks like a history file — true: its
   * columns of the user's own analysis (category, subcategory, transfer mark, tags) are not read; false: read again;
   * omitted — the answer of the file's previous parse (none: read).
   */
  asStatement: z.boolean().optional(),
});

export const parseImportBatchRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/parse",
  operationId: "parseImportBatch",
  summary:
    "«Розібрати» (FR 5, FR 21, IMP-01@main-flows FR 11): with files named, only those are read again (also while the batch is «в обробці»; the others keep their parse, checks and decisions); without, every accepted file. Each with its chosen or matched recipe and its account, in the background; the batch is «в обробці» until the last file is done",
  access: WRITE,
  // #624: each parse answers whether the file holds the recipe's sealed account value — bounded per space and hour
  // (PARSE_FILES_PER_HOUR, in requestParse) on top of the per-address limit of every route.
  bodyLimitBytes: 16 * 1024,
  request: {
    params: batchParams,
    body: z.strictObject({ files: z.array(parseRequestSchema).max(BATCH_LIMITS.files).optional() }),
  },
  problems: ["BATCH_STATE_CONFLICT", "IMPORT_PARSE_INVALID", "TEMPLATE_STALE"],
  response: { status: 200, description: "The batch, «в обробці»", schema: batchSchema },
  handler: async ({ params, body }, ctx) => {
    owner(ctx);
    const { deps, audit, parse } = importSessionsServices(ctx);
    if (!parse) throw new ApiProblem("INTERNAL");
    const { householdId, userId } = ctx.principal;
    const requests = (body.files ?? []) as ParseRequest[];
    // Another space's recipe or account is the same answer as an unknown one; a closed account is not offered (FR 2).
    for (const [i, r] of requests.entries()) {
      if (r.recipeId) {
        const recipe = await parse.recipes.forParse(householdId, r.recipeId);
        if (!recipe) throw refusal(new ParseRequestRefused("UNKNOWN_RECIPE", i, "recipeId"));
        // IMP-07 FR 5, EC1: a stale template is applied only after it is saved again from the editor.
        if (recipe.stale) throw new ApiProblem("TEMPLATE_STALE", { detail: `files[${i}].recipeId` });
      }
      if (r.accountId) {
        const account = await parse.accounts.postingAccount(householdId, r.accountId);
        if (account?.status !== "active")
          throw refusal(new ParseRequestRefused("UNKNOWN_ACCOUNT", i, "accountId"));
      }
    }
    const run = routeTx(ctx);
    const { result, handOffs } = await guarded(() =>
      inSpace(ctx, async (q) => {
        const tx = batchesTx(q);
        // ENG-08@engine FR 16: the flag asked once for the whole request.
        const pinned =
          requests.length > 0 && parse.reparse ? await pinEngine(parse.reparse, householdId) : undefined;
        const engine = (await pinned?.newEngine(householdId))
          ? { ports: pinned!, householdId, before: await tx.decisions(params.batchId) }
          : undefined;
        return requestParse(deps, tx, userId, params.batchId, requests, engine);
      }),
    );
    await handOffNow(audit, householdId, handOffs);
    return presentBatch(result, await run((tx) => tx.files(result.id)), ctx.principal);
  },
});

const parseFileSchema = z.object({
  fileId: z.uuid(),
  position: z.number().int(),
  state: z.enum(["pending", "parsed", "failed"]),
  /**
   * ENG-08@engine FR 16: present and true — the new engine read the file and the space is no longer on it: the batch is
   * not applied and takes no answer on the file until it is read again (the named POST parse) or left out.
   */
  readAgain: z.boolean().optional(),
  /** FR 15: why the file could not be parsed; a ceiling's text names it and advises splitting the file. */
  refusal: rejectionSchema.nullable(),
  /** FR 9: the recipe the file was parsed with, and whether its format matched (IMP-06 FR 6). */
  recipe: z
    .object({
      id: z.uuid(),
      format: z.enum(["match", "changed", "unknown"]),
      /** The recipe's version the file was parsed with (IMP-01 FR 9, AC6); absent for a file parsed before it was kept. */
      version: z.number().int().min(1).optional(),
    })
    .nullable(),
  /**
   * IMP-07 FR 7, AC2: «Формат змінився — перегляньте»: no template matched the file's format, but this one's is similar
   * (header similarity from 0.5); it was not applied. Optional: the clients of the base contract keep compiling.
   */
  changedFormat: z
    .object({ recipeId: z.uuid(), similarity: z.number().min(0.5).max(1) })
    .nullable()
    .optional(),
  /**
   * IMP-09@PoC FR 8, AC5: the file's format as its parse found it — the signature (file-parsers' `FormatSignature`: the
   * normalised header cells, the number of columns and the keys of the preamble; never a value of the file) and the
   * fingerprint that is its hash. «Зберегти як шаблон» sends the signature, so the next file of the format is parsed
   * with the template. Null — no header found, or the file is not parsed yet. Optional: the clients of the base contract
   * keep compiling.
   */
  format: z
    .object({
      fingerprint: z.string().regex(/^fp1:[0-9a-f]{64}$/),
      signature: z
        .object({
          version: z.literal(1),
          columns: z.number().int().min(0).max(512),
          header: z.array(z.string().max(200)).max(512),
          labels: z.array(z.string().max(200)).max(512),
        })
        .strict(),
    })
    .nullable()
    .optional(),
  accountId: z.uuid().nullable(),
  /** IMP-14@import FR 4: the account of the corrected batch, offered for a corrected error file (never chosen for the person). */
  suggestedAccountId: z.uuid().optional(),
  /**
   * IMP-14@import FR 4, FR 5: the file is a correction of this batch of the space (the built-in profile «Файл помилок»);
   * its balance is not reconciled («залишок не перевірявся»). Absent — an ordinary file.
   */
  correction: z.object({ ofBatchId: z.uuid(), balanceChecked: z.literal(false) }).optional(),
  engineVersion: z.string(),
  /** IMP-01 FR 9, AC6: the version of the engine's set of bank profiles the file was parsed with; absent before it was kept. */
  profileSetVersion: z.string().optional(),
  rowCount: z.number().int().nullable(),
  /** IMP-05: the file's checks (masked values only) and its history gap against the previous statement (FR 3). */
  checks: z.looseObject({ currency: z.string().nullable(), flags: z.array(flagSchema) }).nullable(),
  history: z.looseObject({ status: z.enum(["continuous", "gap", "overlap", "unknown"]) }).nullable(),
  previousFileId: z.uuid().nullable(),
  /**
   * IMP-08 FR 2 (rows 230, 230b): what the file says about its own account, for «Створити рахунок» — the bank as the
   * directory names it (GET /v1/accounts/banks), else as the file prints it (`bankInDirectory` false; at most 100
   * characters and 4 digits), the statement's one currency and the card or IBAN as «…» and its last 4 characters. Each
   * part only when the file names it unambiguously; absent until the file is parsed (optional: the clients of the base
   * contract keep compiling). `accountMatch`: how the facts fit the space's accounts when the file was parsed —
   * `picked` (one account; the file's `accountId` unless the person chose another), `several` (the person picks among
   * them), `none` (no account fits: «Створити рахунок»); absent when the file names neither a bank nor a number.
   */
  detected: z
    .object({
      bank: z.string().optional(),
      bankInDirectory: z.boolean().optional(),
      currency: z.string().optional(),
      mask: z.string().optional(),
      accountMatch: z.enum(ACCOUNT_MATCHES).optional(),
      /**
       * IMP-08@main-flows FR 7 (G3 part 3): the space's accounts of the file's bank that a card number no account ends in
       * may be the re-issue of (at most 5): offered as «Це мій наявний»; the default stays «Створити рахунок».
       */
      reissuedAccountIds: z.array(z.uuid()).max(5).optional(),
    })
    .optional(),
  /**
   * BUD-21 FR 2, IMP-08 FR 17 (row 243): whether the file looks like a history file with the user's own analysis — a
   * column of categories or of transfer marks (`looksLikeHistory`; the wizard then asks «вивести правила» or «імпортувати
   * як виписку»); `columns` — the columns of that analysis by number and role, never a value; `asStatement` — the person
   * chose «імпортувати як виписку» and those columns were not read. Absent until the file is parsed.
   */
  historyFile: z
    .object({
      looksLikeHistory: z.boolean(),
      columns: z.array(
        z.object({
          column: z.number().int().min(1),
          role: z.enum(USER_ANALYSIS_ROLES).meta({ "x-extensible-enum": true }),
        }),
      ),
      asStatement: z.boolean(),
    })
    .optional(),
  /**
   * FLW-10@main-flows AC1, IMP-08@main-flows FR 4, AC27 (main-flows PR 7): the facts of the file's card — `kind`
   * (`statement` — a bank statement, `table` — the user's own table), the encoding and delimiter the parse chose (null
   * for a workbook), the period of the rows, the rows parsed of the table's rows, the workbook's sheets the card
   * explains (`continuation` — read as one table with the earlier sheet, `no-transactions` — skipped), and
   * `categoryQuestion` — the only question a statement with a column of categories asks: whose categories they are
   * (`default` `bank`: not carried over and not learned from; `choice`: the person's answer, the default until
   * changed). Absent until the file is parsed, and for a file parsed before the card was kept.
   */
  card: z
    .object({
      kind: z.enum(["statement", "table"]),
      encoding: z.string().nullable(),
      delimiter: z.string().nullable(),
      period: z.object({ from: z.iso.date(), to: z.iso.date() }).nullable(),
      rows: z.object({ parsed: z.number().int().min(0), inTable: z.number().int().min(0) }),
      sheets: z.array(z.object({ sheet: z.string(), reason: z.enum(["continuation", "no-transactions"]) })),
      categoryQuestion: z.object({ default: z.literal("bank"), choice: z.enum(["bank", "user"]) }).nullable(),
    })
    .optional(),
});

/** BUD-21 FR 2 (row 243): the file's columns of the user's analysis as stored (checked again by `maskedChecks`). */
function presentHistoryFile(
  checks: FileReview["checks"],
  asStatement: boolean,
): NonNullable<z.input<typeof parseFileSchema>["historyFile"]> {
  const columns = (checks.userColumns ?? []).map((c) => ({ column: c.column, role: c.role }));
  return { looksLikeHistory: looksLikeHistory(columns), columns, asStatement };
}

/** Only the three facts, each a short text; anything else a stored check holds is dropped (masked values only). */
function presentDetected(
  checks: FileReview["checks"],
): NonNullable<z.input<typeof parseFileSchema>["detected"]> {
  const d = checks.detected ?? {};
  const text = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : undefined);
  const bank = typeof d.bank === "string" ? (bankName(d.bank) ?? undefined) : undefined;
  const currency = text(d.currency, 10);
  const mask = typeof d.mask === "string" && /^…[A-Za-z0-9]{4}$/.test(d.mask) ? d.mask : undefined;
  const match = ACCOUNT_MATCHES.find((m) => m === d.accountMatch);
  return {
    ...(bank !== undefined
      ? { bank, ...(typeof d.bankInDirectory === "boolean" ? { bankInDirectory: d.bankInDirectory } : {}) }
      : {}),
    ...(match !== undefined ? { accountMatch: match } : {}),
    ...reissuedOf(d.reissuedAccountIds),
    ...(currency !== undefined ? { currency } : {}),
    ...(mask !== undefined ? { mask } : {}),
  };
}

/** FLW-10 AC1, IMP-08 FR 4, AC27: the card of a parsed file; none for checks recorded before it was kept. */
function presentCard(
  checks: FileReview["checks"],
  asStatement: boolean,
): NonNullable<z.input<typeof parseFileSchema>["card"]> | undefined {
  const c = checks.card;
  if (!c) return undefined;
  return {
    kind: c.kind,
    encoding: c.encoding,
    delimiter: c.delimiter,
    period: c.period ? { ...c.period } : null,
    rows: { ...c.rows },
    sheets: (checks.sheets ?? []).map((s) => ({ ...s })),
    categoryQuestion: c.categoryQuestion ? { default: "bank", choice: asStatement ? "bank" : "user" } : null,
  };
}

/**
 * The checks without `detected` and `userColumns`: each is its own field (`detected`, `historyFile`). The border-day
 * figures of `bounds` (IMP-08@main-flows FR 21) and `closingOfRows`, `pendingRows` (FR 8) and `noBalances` are the server's own: the schema is loose and would send them.
 */
export function checksWithout(checks: FileReview["checks"]): unknown {
  const without = (of: object, keys: readonly string[]) =>
    Object.fromEntries(Object.entries(of).filter(([key]) => !keys.includes(key)));
  return {
    ...without(checks, ["detected", "userColumns", "card"]),
    ...(checks.bounds
      ? {
          bounds: without(checks.bounds, [
            "beforeLastDay",
            "firstDayAmounts",
            "lastDayAmounts",
            "balanceUnclear",
            "closingEntered",
            "closingOfRows",
            "noBalances",
            "pendingRows",
          ]),
        }
      : {}),
  };
}

function presentParse(
  fileId: string,
  position: number,
  p: FileParse | null,
  review: FileReview | null,
): z.input<typeof parseFileSchema> {
  const refused =
    p?.state === "failed" && p.refusalCode ? parseRefusal(p.refusalCode, storageRejection) : null;
  return {
    fileId,
    position,
    state: p?.state ?? "pending",
    refusal: present(refused),
    recipe:
      p?.usedRecipeId && p.recipeFormat
        ? {
            id: p.usedRecipeId,
            format: p.recipeFormat,
            ...(p.usedRecipeVersion ? { version: p.usedRecipeVersion } : {}),
          }
        : null,
    changedFormat: p?.similar ?? null,
    format:
      p?.state === "parsed" && p.fileFormat
        ? {
            fingerprint: fingerprintOf(p.fileFormat),
            signature: {
              ...p.fileFormat,
              header: [...p.fileFormat.header],
              labels: [...p.fileFormat.labels],
            },
          }
        : null,
    accountId: p?.accountId ?? null,
    ...(review?.suggestedAccountId ? { suggestedAccountId: review.suggestedAccountId } : {}),
    ...(p?.correctsBatchId
      ? { correction: { ofBatchId: p.correctsBatchId, balanceChecked: false as const } }
      : {}),
    engineVersion: p?.engineVersion ?? "",
    ...(p?.profileSetVersion ? { profileSetVersion: p.profileSetVersion } : {}),
    rowCount: p?.rowCount ?? null,
    checks: review ? (checksWithout(review.checks) as z.input<typeof parseFileSchema>["checks"]) : null,
    history: review ? { ...review.history } : null,
    previousFileId: review?.previousFileId ?? null,
    ...(review ? { detected: presentDetected(review.checks) } : {}),
    ...(review ? { historyFile: presentHistoryFile(review.checks, p?.asStatement ?? false) } : {}),
    ...(review && review.checks.card ? { card: presentCard(review.checks, p?.asStatement ?? false)! } : {}),
  };
}

export const getImportBatchParseRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/parse",
  operationId: "getImportBatchParse",
  summary:
    "The parse of each accepted file (FR 5, FR 9, FR 15; IMP-19 FR 4 progress): its state or refusal, recipe, account, engine version, row count, checks and history gap",
  access: READ,
  request: { params: batchParams },
  response: {
    status: 200,
    description: "The batch and its files' parse",
    schema: z.object({
      batch: batchSchema,
      progress: z.object({ pending: z.number().int(), parsed: z.number().int(), failed: z.number().int() }),
      files: z.array(parseFileSchema),
    }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const engineOn = engineFlagOf(importSessionsServices(ctx), ctx.principal.householdId);
    const { view, stale } = await guarded(() =>
      inSpace(ctx, async (q) => {
        const tx = batchesTx(q);
        const view = await parseViewOf(tx, params.batchId);
        return { view, stale: await filesToReadAgain(tx, view.batch, engineOn) };
      }),
    );
    const files = view.files.map((f) => ({
      ...presentParse(f.fileId, f.position, f.parse, f.review),
      ...(stale.has(f.fileId) ? { readAgain: true } : {}),
    }));
    const all = await routeTx(ctx)((tx) => tx.files(view.batch.id));
    const count = (state: string) => files.filter((f) => f.state === state).length;
    return {
      batch: presentBatch(view.batch, all, ctx.principal),
      progress: { pending: count("pending"), parsed: count("parsed"), failed: count("failed") },
      files,
    };
  },
});

const legSchema = z.object({ amount: z.string(), currency: z.string().nullable() });
const rowSchema = z.object({
  row: z.number().int(),
  date: z.string().nullable(),
  valueDate: z.string().nullable(),
  currency: z.string().nullable(),
  /** Exact decimal text, signed (IMP-02 FR 5, FR 6). */
  legs: z.array(legSchema),
  fee: legSchema.nullable(),
  balance: z.string().nullable(),
  original: legSchema.nullable(),
  rate: z.string().nullable(),
  /** The bank's texts; an IBAN or a card number in them is masked to its last 4 characters. */
  description: z.string().nullable(),
  counterparty: z.string().nullable(),
  reference: z.string().nullable(),
  currencyMark: z.object({ text: z.string(), candidates: z.array(z.string()) }).nullable(),
  flags: z.array(z.string().meta({ "x-extensible-enum": true })),
});

export const listImportFileRowsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/files/{fileId}/rows",
  operationId: "listImportFileRows",
  summary:
    "A parsed file's rows (IMP-02 FR 3–5, IMP-06): each as an event with its legs in exact decimals, a page at a time in the order of the file",
  access: READ,
  list: true,
  request: { params: fileParams, query: pageQuery },
  problems: ["BATCH_STATE_CONFLICT"],
  response: { status: 200, description: "A page of the file's rows", schema: pageOf(rowSchema) },
  handler: async ({ params, query }, ctx) => {
    owner(ctx);
    const { parse } = importSessionsServices(ctx);
    if (!parse) throw new ApiProblem("INTERNAL");
    const after = query.cursor ? decodeCursor(query.cursor, z.object({ r: z.number().int().min(0) })).r : 0;
    const { householdId } = ctx.principal;
    const page = await guarded(() =>
      inSpace(ctx, (q) =>
        rowsOf(
          batchesTx(q),
          (purpose, sealed) => parse.keys.openBytes(householdId, purpose, sealed),
          params.batchId,
          params.fileId,
          { limit: query.limit, after },
        ),
      ),
    );
    return {
      items: page.rows.map((e) => ({
        row: e.row,
        date: e.date,
        valueDate: e.valueDate,
        currency: e.currency,
        legs: e.legs.map((l) => ({ ...l })),
        fee: e.fee ? { ...e.fee } : null,
        balance: e.balance,
        original: e.original ? { ...e.original } : null,
        rate: e.rate,
        description: maskText(e.description),
        counterparty: maskText(e.counterparty),
        reference: maskText(e.reference),
        currencyMark: e.currencyMark
          ? { text: e.currencyMark.text, candidates: [...e.currencyMark.candidates] }
          : null,
        flags: [...e.flags],
      })),
      nextCursor: page.more ? encodeCursor({ r: page.rows.at(-1)!.row }) : null,
    };
  },
});

const categoryTargetSchema = z.object({ categoryId: z.uuid(), name: z.string(), groupName: z.string() });
const fileCategoryItemSchema = z.object({
  key: z.string(),
  /** The label as the decision names it back (`value`). */
  label: z.string(),
  count: z.number().int(),
  /** FR 11: `same` — a sure match, `similar` — to be checked, `none` — new. */
  status: z.enum(["same", "similar", "none"]),
  /** FR 10: goes to «Переказ» (decided or suggested). */
  transfer: z.boolean(),
  suggestion: z.discriminatedUnion("action", [
    z.object({ action: z.literal("map"), category: categoryTargetSchema }),
    z.object({ action: z.literal("create"), name: z.string() }),
  ]),
  decision: z
    .discriminatedUnion("action", [
      z.object({ action: z.literal("skip") }),
      z.object({ action: z.literal("map"), category: categoryTargetSchema.nullable() }),
      z.object({
        action: z.literal("create"),
        name: z.string(),
        groupId: z.uuid().nullable(),
        newGroup: z.object({ name: z.string(), type: z.enum(["expense", "income"]) }).nullable(),
      }),
    ])
    .nullable(),
  duplicate: z.enum(["existing", "file"]).nullable(),
});

export const getImportFileCategoriesRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/files/{fileId}/categories",
  operationId: "getImportFileCategories",
  summary:
    "IMP-08@main-flows FR 9–11: the step «Категорії» of a parsed file — the categories its rows name with their counts, the system's match with the space's categories, the person's decisions, duplicates and the summary; nothing is written",
  access: READ,
  request: { params: fileParams },
  problems: ["BATCH_STATE_CONFLICT"],
  response: {
    status: 200,
    description: "The file's categories, most rows first",
    schema: z.object({
      version: z.number().int(),
      /** False — the file has no category column of the user's own: there is no such step. */
      applicable: z.boolean(),
      mode: z.enum(FILE_CATEGORIES_MODES),
      summary: z.object({
        transactions: z.number().int(),
        withCategory: z.number().int(),
        carried: z.number().int(),
        withoutCategory: z.number().int(),
        fileCategories: z.number().int(),
        spaceCategories: z.number().int(),
        existing: z.number().int(),
        newCategories: z.number().int(),
        newGroups: z.number().int(),
        transfers: z.number().int(),
      }),
      unchanged: z.array(
        z.object({
          key: z.string(),
          label: z.string(),
          count: z.number().int(),
          category: categoryTargetSchema,
        }),
      ),
      items: z.array(fileCategoryItemSchema),
    }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { parse, apply } = importSessionsServices(ctx);
    if (!parse || !apply?.categories) throw new ApiProblem("INTERNAL");
    const { householdId } = ctx.principal;
    const read = await guarded(() =>
      inSpace(ctx, (q) =>
        fileCategoryRead(
          batchesTx(q),
          (purpose, sealed) => parse.keys.openBytes(householdId, purpose, sealed),
          params.batchId,
          params.fileId,
        ),
      ),
    );
    const asked = fileCategoryQuestions(read);
    const answer = await apply.categories.match(householdId, asked.labels, asked.ids);
    const list = composeFileCategories(read, answer);
    return { ...list, unchanged: [...list.unchanged], items: list.items.map((i) => ({ ...i })) };
  },
});

// ——— «Застосувати» (IMP-01@PoC FR 11; IMP-04@PoC FR 7, AC9; #637) ———

export const applyImportBatchRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/apply",
  operationId: "applyImportBatch",
  summary:
    "«Застосувати» (IMP-01 FR 11): the batch's rows become transactions in one write under the locks of its accounts, each duplicate left out; applying it again returns the stored result and writes nothing (IMP-04 FR 7)",
  access: WRITE,
  request: { params: batchParams },
  problems: [
    "BATCH_STATE_CONFLICT",
    "IMPORT_NOT_READY",
    "IMPORT_ROWS_REFUSED",
    "IMPORT_PLAN_TOO_LARGE",
    "IMPORT_APPLY_UNSUPPORTED",
    "IMPORT_APPLY_STOPPED",
    "ACCOUNT_CLOSED",
    "RATE_LIMITED",
  ],
  response: {
    status: 200,
    description: "The batch, «застосовано», and the stored result of its apply",
    schema: z.object({
      batch: batchSchema,
      /** Counts by outcome (IMP-04: import, repeat, duplicate, already-imported, merge, possible-duplicate, replace) and excluded, zero, failed (rows the bank marked «Невдала»: no transaction), files. */
      result: z.object({ counts: z.record(z.string(), z.number().int()) }),
      appliedAt: z.string(),
      /** False — the stored result of an earlier apply: nothing was written now. */
      first: z.boolean(),
    }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { deps, audit, parse, apply } = importSessionsServices(ctx);
    if (!parse || !apply) throw new ApiProblem("INTERNAL");
    const { householdId, userId } = ctx.principal;
    // IMP-08@main-flows FR 8: asked again at the apply — the flag may have been turned off since the decision. A batch
    // already applied only returns its stored result, which makes nothing.
    const stored = await guarded(() =>
      inSpace(ctx, async (q) => {
        const tx = batchesTx(q);
        const batch = await tx.findBatch(params.batchId);
        if (!batch || batch.state === "applied") return { accounts: false, categories: false };
        const all = await decisionsOf(tx, params.batchId, { limit: 1_000_000 });
        return {
          accounts: all.some(
            (d) =>
              d.decision.kind === "file-account" &&
              (d.decision.action === "create" ||
                (d.decision.balances?.length ?? 0) > 0 ||
                (d.decision.addCurrencies?.length ?? 0) > 0),
          ),
          // IMP-08@main-flows FR 9: the same at the apply for «Створити категорію».
          categories: all.some((d) => d.decision.kind === "file-category" && d.decision.action === "create"),
        };
      }),
    );
    if (stored.accounts) {
      const gate = importSessionsServices(ctx).accountCreation;
      if (!gate) throw new ApiProblem("INTERNAL");
      await gate.require(householdId, ctx.principal);
    }
    if (stored.categories) {
      const gate = importSessionsServices(ctx).categoryCreation;
      if (!gate) throw new ApiProblem("INTERNAL");
      await gate.require(householdId);
    }
    // ENG-08@engine FR 16: one answer of the flag for the whole apply.
    const engineOn = engineFlagOf(importSessionsServices(ctx), householdId);
    const { result, handOffs } = await guarded(() =>
      applyBatch(
        deps,
        {
          run: (work) => inSpace(ctx, (q) => work(applyTx(q))),
          engineOn,
          mayStop: (batch) => mayCancelImport(ctx.principal, batch),
          open: (purpose, sealed) => parse.keys.openBytes(householdId, purpose, sealed),
          write: (input, plan) => apply.transactions.write(householdId, input, plan),
          ...(apply.pendingOutsideBalance
            ? { pendingOutsideBalance: () => apply.pendingOutsideBalance!(householdId) }
            : {}),
          settle: (input) => apply.transactions.settle(householdId, input),
          ...(apply.accountMemory && apply.newEngine
            ? {
                memory: {
                  enabled: engineOn,
                  remember: (accountId, actorId, source, confirmed) =>
                    apply.accountMemory!.remember(householdId, accountId, actorId, source, confirmed),
                  record: (use) => inSpace(ctx, (q) => formatUsesTx(q).recordUse(use)),
                  failed: memoryFailed("write"),
                },
              }
            : {}),
          progressFailed: (error) =>
            logEvent("import_sessions.apply_progress_deferred", "warn", {
              "ws.module": MODULE,
              "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
            }),
          ...(apply.accounts
            ? {
                createAccount: ({ accountId, ...rest }) =>
                  apply.accounts!.create(householdId, userId, { id: accountId, ...rest }),
                setOpeningBalance: ({ accountId, ...balance }, said) =>
                  apply.accounts!.setOpeningBalance(householdId, userId, accountId, balance, said),
                ...(apply.accounts.balanceState
                  ? {
                      balanceSnapshot: (input) =>
                        balanceSnapshot(
                          { balanceState: (h, a, c) => apply.accounts!.balanceState!(h, a, c) },
                          apply.transactions,
                          householdId,
                          input,
                          deps.now(),
                        ),
                    }
                  : {}),
                // Issue #1653 item 2: the figure now, kept with the batch before it is set (the cancel puts it back).
                ...(apply.cleanup
                  ? {
                      statementState: (accountId: string, currency: string) =>
                        apply.cleanup!.accounts.statementState(householdId, accountId, currency),
                      openingBalanceOf: (accountId: string, currency: string) =>
                        apply.cleanup!.accounts.openingBalanceOf(householdId, accountId, currency),
                    }
                  : {}),
              }
            : {}),
          // IMP-16@main-flows FR 3 (#1782): the wallets the rows add are recorded before they are made.
          ...(apply.cleanup
            ? {
                walletCurrencies: (accountId: string) =>
                  apply.cleanup!.accounts.walletCurrencies(householdId, accountId),
              }
            : {}),
          ...(apply.categories
            ? {
                matchCategories: (labels: readonly string[], ids: readonly string[]) =>
                  apply.categories!.match(householdId, labels, ids),
                createCategory: ({ id, ...rest }) =>
                  apply.categories!.create(householdId, userId, { id, ...rest }),
              }
            : {}),
          plan: (planDeps, request) => planImport(planDeps, householdId, request),
          ...(apply.merchants
            ? {
                merchantsOf: (descriptions, counterparties) =>
                  apply.merchants!.merchantsOf(householdId, descriptions, counterparties),
              }
            : {}),
          ...(apply.cardPayments
            ? { ownSources: (lines) => apply.cardPayments!.ownSourceKeys(householdId, params.batchId, lines) }
            : {}),
        },
        userId,
        params.batchId,
      ),
    );
    await handOffNow(audit, householdId, handOffs);
    // BUD-01 FR 7 (#722 D), IMP-03 FR 16, AC12: the pairing after the apply — the batch's payments to a credit card from
    // an own account become transfers at once, then the one-sided transfers are flagged — only by the apply that wrote
    // the batch (a stored result writes nothing, so nothing is paired again). It runs after the write committed: the
    // apply stands either way; a failure is recorded on the batch with an audit entry, and «Шукати пари знову» on the
    // step «Результат» runs it again.
    if (result.first && apply.cardPayments) {
      const cardPayments = apply.cardPayments;
      const ownSources = result.ownSources;
      await pairing(ctx, params.batchId, () =>
        cardPayments.pairAfterImport(householdId, userId, {
          importBatchId: params.batchId,
          ...(ownSources ? { ownSources } : {}),
        }),
      );
    }
    const run = routeTx(ctx);
    const batch = await run((tx) => tx.findBatch(params.batchId));
    if (!batch) throw new ApiProblem("NOT_FOUND");
    return {
      batch: presentBatch(batch, await run((tx) => tx.files(batch.id)), ctx.principal),
      result: { counts: { ...result.application.result.counts } },
      appliedAt: result.application.appliedAt.toISOString(),
      first: result.first,
    };
  },
});

export const stopImportApplyRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/apply/stop",
  operationId: "stopImportApply",
  summary:
    "IMP-08 FR 13: stops the running write of «Застосувати»: none of the batch's transactions is added and it returns to where it was; no write running, or one that committed already, changes nothing. Who may: as the cancel of an import (IMP-16@import FR 1)",
  access: WRITE,
  request: { params: batchParams },
  response: {
    status: 200,
    description:
      "Whether a running write was asked to stop. A write that commits at that very moment still ends whole: read the batch for the outcome",
    schema: z.object({
      /** False — nothing is being written now: nothing changed. */
      stopping: z.boolean(),
    }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { deps, audit } = importSessionsServices(ctx);
    // A stopped import is a cancelled one for its author: the same people as IMP-16@import FR 1. `findBatch` finds only
    // what this member may read (another's draft is «no such batch»), so the answer tells nothing new.
    const batch = await routeTx(ctx)((tx) => tx.findBatch(params.batchId));
    if (!batch) throw new ApiProblem("NOT_FOUND");
    if (!mayCancelImport(ctx.principal, batch)) throw new ApiProblem("FORBIDDEN");
    const { result, handOffs } = await guarded(() =>
      stopApply(deps, (work) => inSpace(ctx, (q) => work(applyTx(q))), ctx.principal.userId, params.batchId),
    );
    await handOffNow(audit, ctx.principal.householdId, handOffs);
    return { stopping: result.stopping };
  },
});

/** A failure's class only, never a value (П-10). */
function deferred(event: string, error: unknown): void {
  logEvent(event, "warn", {
    "ws.module": "import-sessions",
    "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
  });
}

/**
 * IMP-03 FR 16, AC12: runs `pair` (transfer-matching's `pairAfterImport` for the batch) and records its outcome on the
 * batch with its audit entry (`pairAndRecord`); `rerun` — «Шукати пари знову»: only an applied batch of the space.
 */
async function pairing(
  ctx: ProtectedContext,
  batchId: string,
  pair: () => Promise<unknown>,
  rerun = false,
): Promise<{ readonly failed: boolean }> {
  const { deps, audit } = importSessionsServices(ctx);
  const { householdId, userId } = ctx.principal;
  const ports = {
    run: <T>(work: (tx: ReturnType<typeof applyTx>) => Promise<T>) => inSpace(ctx, (q) => work(applyTx(q))),
    pair,
    failed: (error: unknown) => deferred("import_sessions.pairing_failed", error),
    // The apply's answer stands whatever happens here; «Шукати пари знову» answers the failure itself.
    ...(rerun
      ? {}
      : { unrecorded: (error: unknown) => deferred("import_sessions.pairing_unrecorded", error) }),
  };
  const { result, handOffs } = await (rerun ? rerunPairing : pairAndRecord)(deps, ports, userId, batchId);
  await handOffNow(audit, householdId, handOffs);
  return result;
}

// ——— Крок «Результат» (IMP-08@PoC FR 11, FR 12, AC7; plan row 138, the server part) ———

const applyCountsSchema = z.object({ counts: z.record(z.string(), z.number().int()) });

export const getImportBatchResultRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/result",
  operationId: "getImportBatchResult",
  summary:
    "The wizard's step «Результат» (IMP-08 FR 11, AC7), read again at any time: the stored result of the batch's apply (created, replaced, skipped rows) and what is left after it as the space is now — card payments recorded as transfers, proposals of transfers with a side of this batch («Пари · N»), the batch's transactions without a category («До розбору»)",
  access: READ,
  request: { params: batchParams },
  problems: ["BATCH_STATE_CONFLICT"],
  response: {
    status: 200,
    description: "The batch, the stored result of its apply and the counts of what is left to do after it",
    schema: z.object({
      batch: batchSchema,
      /** The same counts as the apply's response (IMP-04 outcomes and excluded, zero, failed, files). */
      result: applyCountsSchema,
      appliedAt: z.string(),
      /**
       * What is left after the apply, as the space is now; null — the batch is «відкочено» (`batch.state`
       * `rolled-back`): its transactions are rolled back, nothing is left, and `result` is only the record of the apply.
       */
      followUp: z
        .object({
          /** «N платежів на картку записано як переказ» (IMP-03 FR 15): 0 until the apply records them. */
          cardPaymentTransfers: z.number().int(),
          /** «N пар переказів», «Пари · N»: proposals with a side of this batch; `more` — the read was capped. */
          transferProposals: z.object({ count: z.number().int(), more: z.boolean() }),
          /** IMP-03 FR 17: how many pairs the system joined by itself after this batch's import. */
          joinedPairs: z.number().int().optional(),
          /** «N без категорії» (the queue «До розбору»): shown, not split, no side of a transfer. */
          uncategorized: z.number().int(),
          /**
           * IMP-08@main-flows FR 14: how many of `uncategorized` still wait for the automatic categorisation; it always
           * reaches 0 (a job given up on does not count). Above 0 the step reads the result again.
           */
          categorizing: z.number().int(),
          /**
           * IMP-03 FR 16, AC12: the pairing after the apply failed (the apply is kept); the step offers «Шукати пари
           * знову» (`POST …/pairing`). False — it did not fail, or it was run again and succeeded.
           */
          pairingFailed: z.boolean(),
        })
        .nullable(),
      /**
       * #674: the batch's rollback (IMP-16 FR 9) — for a batch «відкочено», the counts that are current for it, the
       * same as the rollback's response; null — not rolled back.
       */
      rollback: z
        .object({
          mode: z.enum(ROLLBACK_MODES),
          /** rolledBack, kept (changed by the person), transfers (both sides in the batch, kept), restored. */
          counts: z.record(z.string(), z.number().int()),
          /** The transactions kept, at most 200 (the counts name them all). */
          kept: z.array(z.uuid()),
          rolledBackAt: z.string(),
          /**
           * IMP-16 FR 3 (#674, #976): the rolled-back transactions whose journal reversal is not written yet (the
           * worker or the daily recovery writes it); above 0 the step shows «Партія відкочується», 0 — «відкочено».
           */
          reversalsPending: z.number().int().min(0),
        })
        .nullable(),
    }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { result: services } = importSessionsServices(ctx);
    if (!services) throw new ApiProblem("INTERNAL");
    const { householdId } = ctx.principal;
    const run = routeTx(ctx);
    // The batch of the session's space only: another space's (or none) is «not found» before any module is asked.
    const { batch, application, rollback } = await guarded(() =>
      inSpace(ctx, (q) => batchResult(applyTx(q), params.batchId)),
    );
    // #673: a rolled-back batch has nothing left to do — no module is asked, and its old counts are not shown as current.
    const followUp = hasFollowUp(batch)
      ? await followUpOf(
          {
            transactions: (query) => services.transactions.page(householdId, query),
            categoriesOf: (ids) => services.categories.categoriesOf(householdId, ids),
            undispatched: (ids) => services.transactions.createdUndispatched(householdId, ids),
            queued: (ids) => services.categories.queued(householdId, ids),
            proposals: (batchId) => services.proposals.countFor(householdId, batchId),
            ...(services.proposals.joinedFor
              ? { joined: (batchId: string) => services.proposals.joinedFor!(householdId, batchId) }
              : {}),
          },
          batch.id,
        )
      : null;
    return {
      batch: presentBatch(batch, await run((tx) => tx.files(batch.id)), ctx.principal),
      result: { counts: { ...application.result.counts } },
      appliedAt: application.appliedAt.toISOString(),
      followUp: followUp && {
        cardPaymentTransfers: followUp.cardPaymentTransfers,
        transferProposals: { ...followUp.transferProposals },
        ...(followUp.joinedPairs !== undefined ? { joinedPairs: followUp.joinedPairs } : {}),
        uncategorized: followUp.uncategorized,
        categorizing: followUp.categorizing,
        pairingFailed: Boolean(application.pairingFailedAt),
      },
      rollback: rollback && {
        mode: rollback.mode,
        counts: { ...rollback.counts },
        kept: [...rollback.kept],
        rolledBackAt: rollback.rolledBackAt.toISOString(),
        // Asked only for a batch of the caller's space that is rolled back (found above).
        reversalsPending: await services.transactions.reversalsPending(householdId, batch.id),
      },
    };
  },
});

/**
 * IMP-03@PoC FR 16, AC12 — «Шукати пари знову» on the step «Результат»: the pairing after the batch's apply (the card
 * payments from an own account marked as transfers, the one-sided transfers flagged; transfer-matching
 * `pairAfterImport`) runs again for that batch; nothing else is confirmed (IMP-03 FR 8). The apply's own permission
 * (`household.data.write`, a scoped member — 404); a batch of another space — 404 before anything runs; a batch that is
 * not «застосовано» with its apply finished (not applied, applying, rolled back) — 409. Its outcome is recorded on the
 * batch with an audit entry; a failure again answers 200 with `pairingFailed: true` (the apply stands).
 */
export const rerunImportBatchPairingRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/pairing",
  operationId: "rerunImportBatchPairing",
  summary:
    "«Шукати пари знову» for an applied batch (IMP-03 FR 16, AC12): the pairing after its apply runs again — card payments from an own account become transfers, one-sided transfers are flagged; its failure is recorded on the batch",
  access: WRITE,
  request: { params: batchParams },
  problems: ["BATCH_STATE_CONFLICT"],
  response: {
    status: 200,
    description: "The outcome of the pairing run now",
    schema: z.object({
      /** It failed again: the batch keeps the failure and the step offers the search again. */
      pairingFailed: z.boolean(),
    }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { apply } = importSessionsServices(ctx);
    if (!apply) throw new ApiProblem("INTERNAL");
    const { householdId, userId } = ctx.principal;
    const cardPayments = apply.cardPayments;
    const { failed } = await guarded(() =>
      pairing(
        ctx,
        params.batchId,
        async () => {
          if (cardPayments)
            await cardPayments.pairAfterImport(householdId, userId, { importBatchId: params.batchId });
        },
        true,
      ),
    );
    return { pairingFailed: failed };
  },
});

// ——— «Відкотити» (IMP-04@PoC FR 8, AC7, AC8, AC12; IMP-16@PoC FR 1–5, FR 9; wave 2 row 44) ———

export const rollbackImportBatchRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/rollback",
  operationId: "rollbackImportBatch",
  summary:
    "«Відкотити» (IMP-04 FR 8, IMP-16): within 30 days of the apply, by the Owner, an Admin or the batch's author, every transaction of the batch is rolled back by a reversal in the journal — never deleted — and what was merged into it comes back; ones the person changed are kept with «Залишити змінені» (the default); rolling back again returns the stored result",
  access: WRITE,
  request: {
    params: batchParams,
    body: z.object({
      /** «Залишити змінені» (`keep-changed`, the default) or «Відкотити все» (`all`; IMP-16 FR 4). */
      mode: z.enum(ROLLBACK_MODES).optional(),
    }),
  },
  problems: ["BATCH_STATE_CONFLICT", "IMPORT_ROLLBACK_EXPIRED", "ACCOUNT_CLOSED", "RATE_LIMITED"],
  response: {
    status: 200,
    description: "The batch, «відкочено», and the result of its rollback",
    schema: z.object({
      batch: batchSchema,
      rollback: z.object({
        mode: z.enum(ROLLBACK_MODES),
        /** rolledBack, kept (changed by the person), transfers (both sides of a transfer in the batch, kept; a transfer with a side outside it is unlinked and counted in rolledBack), restored (merged into a rolled-back one, back). */
        counts: z.record(z.string(), z.number().int()),
        /** The transactions kept, at most 200 (the counts name them all). */
        kept: z.array(z.uuid()),
        rolledBackAt: z.string(),
      }),
      /** False — the batch was rolled back before: nothing changed now (IMP-16 FR 3). */
      first: z.boolean(),
    }),
  },
  handler: async ({ params, body }, ctx) => {
    await mayCancelOrRefuse(ctx, params.batchId);
    const { deps, audit, apply } = importSessionsServices(ctx);
    if (!apply) throw new ApiProblem("INTERNAL");
    const { householdId, userId } = ctx.principal;
    const { result, handOffs } = await guarded(() =>
      rollbackBatch(
        deps,
        {
          run: (work) => inSpace(ctx, (q) => work(applyTx(q))),
          rollback: (input) => apply.transactions.rollback(householdId, input),
          rolledBack: (batchId) => apply.transactions.rolledBack(householdId, batchId),
          ...(apply.cleanup
            ? {
                cleanup: cleanupPortsFor(householdId, {
                  accounts: apply.cleanup.accounts,
                  categories: apply.cleanup.categories,
                  transactions: apply.transactions,
                }),
              }
            : {}),
        },
        userId,
        params.batchId,
        body.mode ?? "keep-changed",
      ),
    );
    await handOffNow(audit, householdId, handOffs);
    const run = routeTx(ctx);
    const batch = await run((tx) => tx.findBatch(params.batchId));
    if (!batch) throw new ApiProblem("NOT_FOUND");
    return {
      batch: presentBatch(batch, await run((tx) => tx.files(batch.id)), ctx.principal),
      rollback: {
        mode: result.rollback.mode,
        counts: { ...result.rollback.counts },
        kept: [...result.rollback.kept],
        rolledBackAt: result.rollback.rolledBackAt.toISOString(),
      },
      first: result.first,
    };
  },
});

/**
 * IMP-16@PoC FR 4, IMP-04@PoC FR 8 (owner, 2026-11-26, decision 13): what the dialog «Відкотити партію? Буде відкочено
 * N транзакцій; змінені вручну транзакції (M) збережуться» says before it is confirmed. Read like «Результат» (any role
 * of the space, a scoped member — 404): only counts of what the reader may see already; the rollback itself: the Owner,
 * an Admin or the Editor who ran the import (IMP-16@import; `POST …/rollback`).
 */
const stayEntrySchema = z.object({
  id: z.uuid(),
  /** `changed` — only transactions «змінені вручну» (kept by the flag) hold it; `elsewhere` — transactions not from this import. */
  reasons: z.array(z.enum(["changed", "elsewhere", "rule", "recurring", "budget", "merged", "system"])),
});
const walletRefSchema = z.object({ accountId: z.uuid(), currency: z.string() });
const cleanupPlanSchema = z.object({
  accounts: z.object({ remove: z.array(z.uuid()), keep: z.array(stayEntrySchema) }),
  /** IMP-16@main-flows FR 3 (#1782): currencies (wallets) the import added to existing accounts. */
  wallets: z.object({
    remove: z.array(walletRefSchema),
    keep: z.array(walletRefSchema.extend({ reasons: stayEntrySchema.shape.reasons })),
  }),
  categories: z.object({ remove: z.array(z.uuid()), keep: z.array(stayEntrySchema) }),
  groups: z.object({ remove: z.array(z.uuid()), keep: z.array(z.uuid()) }),
});

/** The dialog's «Що зникне» / «Що лишиться»: module records, transactions and categories read only (FR 3, FR 6). */
async function removalPreview(
  ctx: ProtectedContext,
  batchId: string,
  rolling: { readonly keepChanged: readonly string[]; readonly all: readonly string[] },
  apply: NonNullable<ReturnType<typeof importSessionsServices>["apply"]>,
) {
  const { householdId } = ctx.principal;
  const data = await inSpace(ctx, async (q) => {
    const tx = applyTx(q);
    return {
      accounts: await tx.createdAccounts(batchId, CREATED_ACCOUNTS_MAX),
      wallets: await tx.addedWallets(batchId, ADDED_WALLETS_MAX),
      restoring: [...new Set((await tx.skippedOf(batchId)).map((r) => r.accountId.toLowerCase()))],
      categories: await tx.createdCategories(batchId, CREATED_CATEGORIES_MAX),
    };
  });
  // Only a wallet that is there now can go: a recorded one the write never made names nothing.
  const have = new Map<string, readonly string[]>();
  for (const id of new Set(data.wallets.map((w) => w.accountId)))
    have.set(id, (await apply.cleanup!.accounts.walletCurrencies(householdId, id)) ?? []);
  const wallets = data.wallets.filter((w) => have.get(w.accountId)?.includes(w.currency));
  return previewCleanup(
    {
      accountsHolding: (ids, ignoring) => apply.transactions.accountsHolding(householdId, ids, ignoring),
      walletsHolding: (items, ignoring) => apply.transactions.walletsHolding(householdId, items, ignoring),
      walletsKeptByAccounts: (items) => apply.cleanup!.accounts.walletsKept(householdId, items),
      planCategories: (items, ignoring) => apply.cleanup!.categories.plan(householdId, items, ignoring),
    },
    { ...data, wallets },
    rolling,
  );
}

export const getImportBatchRollbackRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/rollback",
  operationId: "getImportBatchRollback",
  summary:
    "The rollback dialog before it is confirmed (IMP-16 FR 4): how many transactions «Відкотити» takes with «Залишити змінені вручну» on, how many the person changed after the apply (kept with it on, rolled back with it off) and how many are sides of a transfer both of whose sides are in the batch (kept either way; a transfer with a side outside the batch is unlinked and rolled back like any other, IMP-16 FR 6); and how many rows of later batches skipped as duplicates of it will be created in those batches after it (IMP-16 FR 7); null while the batch cannot be rolled back (not applied, still applying, past the 30 days or rolled back)",
  access: READ,
  request: { params: batchParams },
  response: {
    status: 200,
    description: "The batch and the counts of its rollback dialog",
    schema: z.object({
      batch: batchSchema,
      rollback: z
        .object({
          /** N: rolled back with «Залишити змінені вручну» on; with it off — `transactions + changed`. */
          transactions: z.number().int(),
          /** M: changed by the person after the apply (a category «вручну», a split, a note of their own). */
          changed: z.number().int(),
          /** Sides of a transfer both of whose sides are in the batch: kept either way (IMP-16 FR 6); a side whose other side is outside it is unlinked and counted in `transactions`. */
          transfers: z.number().int(),
          /**
           * IMP-16 FR 7: rows of later batches (still «застосовано») skipped as duplicates of this batch's transactions or
           * as a file this batch brought in whole («уже імпортовано»); after the rollback they are created in those batches
           * (a row whose original «Залишити змінені вручну» keeps is not). The same with the flag on and off.
           */
          skippedLater: z.number().int(),
          /** IMP-16@main-flows FR 6: sides of pairs both of whose sides are in the batch: they go as one (`transactions` counts both sides). */
          pairs: z.number().int(),
          /**
           * IMP-16@main-flows FR 3, FR 6, AC3, AC4: what the cancel removes («Що зникне») and what stays with the reason
           * («Що лишиться»), with «Залишити змінені вручну» on (`keepChanged`) and off (`all`); null — no cleanup wired.
           */
          removal: z.object({ keepChanged: cleanupPlanSchema, all: cleanupPlanSchema }).nullable(),
        })
        .nullable(),
    }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { deps, apply } = importSessionsServices(ctx);
    if (!apply) throw new ApiProblem("INTERNAL");
    const run = routeTx(ctx);
    // The batch of the session's space only: another space's (or none) is «not found» before module transactions is asked.
    const batch = await run((tx) => tx.findBatch(params.batchId));
    if (!batch) throw new ApiProblem("NOT_FOUND");
    const open =
      batch.state === "applied" &&
      !batch.applying &&
      !!batch.appliedAt &&
      deps.now() <= rollbackUntil(batch.appliedAt);
    const preview = open
      ? await apply.transactions.rollbackPreview(ctx.principal.householdId, batch.id)
      : null;
    return {
      batch: presentBatch(batch, await run((tx) => tx.files(batch.id)), ctx.principal),
      rollback: preview && {
        transactions: preview.transactions,
        changed: preview.changed,
        transfers: preview.transfers,
        pairs: preview.pairs,
        skippedLater: await inSpace(ctx, (q) => applyTx(q).skippedCountOf(batch.id)),
        removal: apply.cleanup ? await removalPreview(ctx, batch.id, preview.rolling, apply) : null,
      },
    };
  },
});

export const importSessionsRoutes = [
  createImportBatchRoute,
  listImportBatchesRoute,
  getImportBatchRoute,
  uploadImportFilesRoute,
  cancelImportBatchRoute,
  deleteImportBatchRoute,
  removeImportFileRoute,
  linkImportOriginalRoute,
  openImportOriginalRoute,
  decideImportBatchRoute,
  listImportDecisionsRoute,
  listImportCreatedAccountsRoute,
  listImportCreatedCategoriesRoute,
  listImportAccountsRoute,
  importBatchReadinessRoute,
  parseImportBatchRoute,
  getImportBatchParseRoute,
  listImportFileRowsRoute,
  getImportFileCategoriesRoute,
  applyImportBatchRoute,
  stopImportApplyRoute,
  getImportBatchResultRoute,
  rerunImportBatchPairingRoute,
  rollbackImportBatchRoute,
  getImportBatchRollbackRoute,
];
