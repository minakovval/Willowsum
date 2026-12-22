import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import {
  defineRoute,
  DOWNLOAD_RESPONSE,
  type ProtectedContext,
  type UploadInput,
} from "../../../../platform/http/route.ts";
import {
  FILE_LIMITS,
  FileNotFoundError,
  FileRejectedError,
  FileScanUnavailableError,
  UploadMemoryBusyError,
  type Stored,
  type StoredFile,
} from "../../../file-storage/index.ts";
import {
  attach,
  attachable,
  detach,
  releaseUnused,
  type AttachRefusal,
} from "../../application/attachments.ts";
import { attachmentsTx } from "../db/attachments.ts";
import { transactionsTx } from "../db/store.ts";
import { ATTRIBUTES, caller, params, refuseScoped } from "./routes.ts";
import { transactionsServices, type AttachmentFiles } from "./services.ts";

/**
 * BUD-13@import FR 4: the attachments of a transaction. Behind the release flag and feature key
 * `transactions.attributes`. The rights are the transaction's: the space is the session's, a transaction or an
 * attachment of another space is «not found», and so is everything for a scoped member. A file is stored only after the
 * virus check, and read only through a signed link of at most 15 minutes made after the same checks.
 */
const MODULE = "transactions";

const fileParams = params.extend({ fileId: z.uuid() });

const attachmentSchema = z.object({
  id: z.uuid(),
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
  /** When it was attached. */
  attachedAt: z.string(),
});

const presented = (file: StoredFile, attachedAt: Date) => ({
  id: file.id,
  fileName: file.fileName,
  contentType: file.contentType,
  sizeBytes: file.sizeBytes,
  attachedAt: attachedAt.toISOString(),
});

function services(ctx: ProtectedContext) {
  refuseScoped(ctx);
  const { deps, files } = transactionsServices(ctx);
  // A process without the storage serves no attachment (fail closed).
  if (!files) throw new ApiProblem("MODULE_UNAVAILABLE");
  return { deps, files };
}

function refused(refusal: AttachRefusal): ApiProblem {
  switch (refusal) {
    case "not-found":
      return new ApiProblem("NOT_FOUND");
    case "merged":
      return new ApiProblem("TRANSACTION_MERGED");
    case "closed":
      return new ApiProblem("ACCOUNT_CLOSED");
    case "full":
      return new ApiProblem("ATTACHMENTS_LIMIT");
  }
}

function storeProblem(error: unknown): unknown {
  if (error instanceof FileRejectedError) {
    const r = error.rejection;
    return new ApiProblem(r.status === 413 ? "FILE_TOO_LARGE" : "FILE_REJECTED", {
      detail: r.message.en,
      extensions: { rejection: { code: r.code, ...(r.ceiling ? { ceiling: r.ceiling } : {}) } },
    });
  }
  // IMP-19@import FR 6: the check could not run — nothing was stored; the upload may be repeated.
  if (error instanceof FileScanUnavailableError) return new ApiProblem("MODULE_UNAVAILABLE");
  if (error instanceof UploadMemoryBusyError) return new ApiProblem("RATE_LIMITED", { retryAfterS: 60 });
  return error;
}

/** The first file of the request, stored; anything after it is never read. */
async function storeOne(
  files: AttachmentFiles,
  upload: UploadInput,
  householdId: string,
  actorId: string,
): Promise<Stored> {
  const budget = files.budget(upload.declaredBytes);
  let stored: Stored | null = null;
  for await (const part of upload.files) {
    if (stored) {
      part.stream.destroy();
      continue;
    }
    try {
      stored = await files.store({
        householdId,
        actorId,
        kind: "attachment",
        fileName: part.fileName,
        budget,
        body: part.stream,
      });
    } catch (error) {
      throw storeProblem(error);
    }
  }
  if (!stored)
    throw new ApiProblem("VALIDATION_FAILED", {
      errors: [{ in: "body", path: "files", issue: "required" }],
    });
  return stored;
}

/** Removes the file if no transaction of the space links it. */
function release(ctx: ProtectedContext, files: AttachmentFiles, fileId: string): Promise<void> {
  const { householdId, userId } = ctx.principal;
  return ctx.inHousehold((q) =>
    releaseUnused(attachmentsTx(q), householdId, fileId, () => files.remove(householdId, fileId, userId)),
  );
}

export const addAttachmentRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/transactions/{transactionId}/attachments",
  operationId: "addTransactionAttachment",
  summary:
    "Attaches one file (JPG, PNG, HEIC or PDF up to 20 MB; at most 10 per transaction) after its virus check; bytes the space already holds are not stored again and the answer says `duplicate` (BUD-13 FR 4)",
  access: { permission: "household.data.write", feature: ATTRIBUTES },
  rateLimit: "upload",
  // One file; the platform's stop is above the file's own 20 MB, so a larger file is answered with its reason.
  upload: { maxFiles: 1, maxBytes: FILE_LIMITS.fileBytes + 1024 * 1024 },
  problems: [
    "ACCOUNT_CLOSED",
    "TRANSACTION_MERGED",
    "ATTACHMENTS_LIMIT",
    "FILE_REJECTED",
    "FILE_TOO_LARGE",
    "PAYLOAD_TOO_LARGE",
    "REQUEST_TIMEOUT",
    "MODULE_UNAVAILABLE",
  ],
  request: { params },
  response: {
    status: 201,
    description: "The attachment; `duplicate` — the space already had this file",
    schema: z.object({ attachment: attachmentSchema, duplicate: z.boolean() }),
  },
  handler: async ({ params, upload }, ctx) => {
    const { deps, files } = services(ctx);
    const { householdId, userId } = ctx.principal;
    const id = params.transactionId;
    if (!upload) throw new ApiProblem("INTERNAL");
    const before = await ctx.inHousehold((q) =>
      attachable(deps, transactionsTx(q), attachmentsTx(q), householdId, id),
    );
    if (before !== "ok") throw refused(before);
    const stored = await storeOne(files, upload, householdId, userId);
    let linked = false;
    try {
      const outcome = await ctx.inHousehold((q) =>
        attach(deps, transactionsTx(q), attachmentsTx(q), caller(ctx), id, stored.id, () =>
          files.find(householdId, stored.id).then(
            () => true,
            (error: unknown) => {
              if (error instanceof FileNotFoundError) return false;
              throw error;
            },
          ),
        ),
      );
      // Its only link was removed while this upload stored it: the upload is repeated.
      if (outcome === "gone") throw new ApiProblem("MODULE_UNAVAILABLE");
      if (outcome !== "attached" && outcome !== "already") throw refused(outcome);
      linked = true;
      const links = await ctx.inHousehold((q) => attachmentsTx(q).list(householdId, id));
      const at = links.find((l) => l.fileId === stored.id)?.attachedAt ?? stored.createdAt;
      return {
        attachment: presented(stored, at),
        duplicate: stored.duplicate === true || outcome === "already",
      };
    } finally {
      // A file this request stored and did not link stays nowhere.
      if (!linked && !stored.duplicate) await release(ctx, files, stored.id);
    }
  },
});

/** The transaction of the caller's space with its attachments; anything else is «not found». */
async function linksOf(ctx: ProtectedContext, transactionId: string) {
  const { householdId } = ctx.principal;
  return ctx.inHousehold(async (q) => {
    if (!(await transactionsTx(q).find(householdId, transactionId))) throw new ApiProblem("NOT_FOUND");
    return attachmentsTx(q).list(householdId, transactionId);
  });
}

async function attached(ctx: ProtectedContext, transactionId: string, fileId: string): Promise<void> {
  const links = await linksOf(ctx, transactionId);
  if (!links.some((l) => l.fileId === fileId)) throw new ApiProblem("NOT_FOUND");
}

function found<T>(work: Promise<T>): Promise<T> {
  return work.catch((error: unknown) => {
    throw error instanceof FileNotFoundError ? new ApiProblem("NOT_FOUND") : error;
  });
}

/** Null for «not found»; anything else is the failure it was. */
function missing(error: unknown): null {
  if (error instanceof ApiProblem && error.code === "NOT_FOUND") return null;
  throw error;
}

export const listAttachmentsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/transactions/{transactionId}/attachments",
  operationId: "listTransactionAttachments",
  summary: "The attachments of a transaction, the oldest first (BUD-13 FR 4)",
  access: { permission: "household.data.read", feature: ATTRIBUTES },
  problems: ["MODULE_UNAVAILABLE"],
  request: { params },
  response: {
    status: 200,
    description: "The attachments",
    schema: z.object({ items: z.array(attachmentSchema) }),
  },
  handler: async ({ params }, ctx) => {
    const { files } = services(ctx);
    const links = await linksOf(ctx, params.transactionId);
    const items = [];
    for (const link of links) {
      // A link whose file the storage no longer has is left out; the others are still listed.
      const file = await found(files.find(ctx.principal.householdId, link.fileId)).catch(missing);
      if (file) items.push(presented(file, link.attachedAt));
    }
    return { items };
  },
});

export const linkAttachmentRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/transactions/{transactionId}/attachments/{fileId}/link",
  operationId: "linkTransactionAttachment",
  summary: "A signed link to an attachment, valid for at most 15 minutes, this space only (BUD-13 FR 4)",
  access: { permission: "household.data.read", feature: ATTRIBUTES },
  problems: ["MODULE_UNAVAILABLE"],
  request: { params: fileParams },
  response: {
    status: 200,
    description: "The link's token and when it expires",
    schema: z.object({ token: z.string(), expiresAt: z.string() }),
  },
  handler: async ({ params }, ctx) => {
    const { files } = services(ctx);
    await attached(ctx, params.transactionId, params.fileId);
    const link = await found(files.link(ctx.principal.householdId, params.fileId));
    return { token: link.token, expiresAt: link.expiresAt.toISOString() };
  },
});

export const openAttachmentRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/transactions/{transactionId}/attachments/{fileId}/content",
  operationId: "openTransactionAttachment",
  summary: "Opens a signed link: the file's bytes, only as a download with `nosniff` (BUD-13 FR 4)",
  access: { permission: "household.data.read", feature: ATTRIBUTES },
  download: true,
  problems: ["MODULE_UNAVAILABLE"],
  request: {
    params: fileParams,
    query: z.object({
      token: z
        .string()
        .min(1)
        .max(256)
        .regex(/^[A-Za-z0-9._-]+$/),
    }),
  },
  response: { status: 200, description: "The file, as a download", schema: DOWNLOAD_RESPONSE },
  handler: async ({ params, query }, ctx) => {
    const { files } = services(ctx);
    await attached(ctx, params.transactionId, params.fileId);
    return found(files.open(ctx.principal.householdId, query.token, params.fileId));
  },
});

export const removeAttachmentRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/transactions/{transactionId}/attachments/{fileId}",
  operationId: "removeTransactionAttachment",
  summary:
    "Takes a file off the transaction; a file no transaction has is removed from the storage (BUD-13 FR 4)",
  access: { permission: "household.data.write", feature: ATTRIBUTES },
  problems: ["ACCOUNT_CLOSED", "TRANSACTION_MERGED", "MODULE_UNAVAILABLE"],
  request: { params: fileParams },
  response: { status: 200, description: "Removed", schema: z.object({ removed: z.literal(true) }) },
  handler: async ({ params }, ctx) => {
    const { deps, files } = services(ctx);
    const outcome = await ctx.inHousehold((q) =>
      detach(deps, transactionsTx(q), attachmentsTx(q), caller(ctx), params.transactionId, params.fileId),
    );
    if (outcome !== "removed") throw refused(outcome);
    await release(ctx, files, params.fileId);
    return { removed: true as const };
  },
});

export const attachmentRoutes = [
  addAttachmentRoute,
  listAttachmentsRoute,
  linkAttachmentRoute,
  openAttachmentRoute,
  removeAttachmentRoute,
];
