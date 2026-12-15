import { inSpace } from "./space.ts";
import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, DOWNLOAD_RESPONSE, type ProtectedContext } from "../../../../platform/http/route.ts";
import { logEvent } from "../../../../platform/telemetry/signals.ts";
import { errorFileOf, errorRowsOfFile, type ErrorFileOpen } from "../../application/index.ts";
import { ERROR_FILE_LOCALES } from "../../domain/index.ts";
import { applyTx } from "../db/store.ts";
import { guarded, owner } from "./routes.ts";
import { importSessionsServices } from "./services.ts";

/**
 * The error file of an import (IMP-14@PoC FR 1–3, IMP-14@main-flows FR 2 — also of a parsed batch before the apply, plan row 52 — the server part; the screens are row 140). Two routes:
 * `POST .../files/{fileId}/errors/link` (a short signed link, ≤ 15 minutes, and how many rows the file holds) and
 * `GET /v1/import/error-files/{token}` (the CSV as a download). Both need `household.data.read`; the space is the
 * session's (П-5): a batch, a file or a link of another space, a file with no error row, or a scoped member — «not
 * found». No plan limit: the technical ceiling is the apply's (an error file never has more rows than a batch writes).
 * A row's value is in the file's bytes only, never in a log or an error body.
 */
const MODULE = "import-sessions";
const READ = { permission: "household.data.read", feature: "data.import" } as const;
const fileParams = z.object({ batchId: z.uuid(), fileId: z.uuid() });

const io = (ctx: ProtectedContext): ErrorFileOpen => {
  const { parse } = importSessionsServices(ctx);
  if (!parse) throw new ApiProblem("INTERNAL");
  const { householdId } = ctx.principal;
  return { open: (purpose, sealed) => parse.keys.openBytes(householdId, purpose, sealed) };
};

const run = <T>(ctx: ProtectedContext, work: (tx: ReturnType<typeof applyTx>) => Promise<T>) =>
  inSpace(ctx, (q) => work(applyTx(q)));

export const linkImportErrorFileRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/files/{fileId}/errors/link",
  operationId: "linkImportErrorFile",
  summary:
    "A short signed link to the error file of a batch's file — before the write, on the step «Перевірка» (a parsed batch; IMP-14@main-flows FR 2), or after it (IMP-14 FR 3): valid for at most 15 minutes, this space only; not found when the file has no error row",
  access: READ,
  request: { params: fileParams },
  problems: ["BATCH_STATE_CONFLICT", "IMPORT_PLAN_TOO_LARGE"],
  response: {
    status: 200,
    description: "The link's token, when it expires and how many rows the file holds",
    schema: z.object({ token: z.string(), expiresAt: z.string(), rows: z.number().int().min(1) }),
  },
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { errorLinks } = importSessionsServices(ctx);
    if (!errorLinks) throw new ApiProblem("INTERNAL");
    const opener = io(ctx);
    const rows = await guarded(
      async () => (await run(ctx, (tx) => errorRowsOfFile(tx, opener, params.batchId, params.fileId))).length,
    );
    const link = errorLinks.sign(ctx.principal.householdId, params.fileId);
    return { token: link.token, expiresAt: link.expiresAt.toISOString(), rows };
  },
});

export const openImportErrorFileRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/error-files/{token}",
  operationId: "openImportErrorFile",
  summary:
    "Opens a signed link to an error file (IMP-14 FR 1, FR 2): CSV, UTF-8 with a BOM, comma; the reason in the interface language `locale`; only as a download with `nosniff`; another space's or an expired link — not found",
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
    query: z.object({ locale: z.enum(ERROR_FILE_LOCALES).default("uk") }),
  },
  problems: ["BATCH_STATE_CONFLICT", "IMPORT_PLAN_TOO_LARGE"],
  response: { status: 200, description: "The error file, as a download", schema: DOWNLOAD_RESPONSE },
  handler: async ({ params, query }, ctx) => {
    owner(ctx);
    const { errorLinks } = importSessionsServices(ctx);
    if (!errorLinks) throw new ApiProblem("INTERNAL");
    const { householdId } = ctx.principal;
    const batchFileId = errorLinks.verify(householdId, params.token);
    if (!batchFileId) throw new ApiProblem("NOT_FOUND");
    const opener = io(ctx);
    const batchId = await inSpace(ctx, (q) => applyTx(q).batchOfFile(batchFileId));
    if (!batchId) throw new ApiProblem("NOT_FOUND");
    const file = await guarded(() =>
      run(ctx, (tx) => errorFileOf(tx, opener, batchId, batchFileId, query.locale)),
    );
    // Counts and ids only (NFR-17): never a value of a row.
    logEvent("import_sessions.error_file_opened", "info", { "ws.module": MODULE, "import.rows": file.rows });
    const body = file.bytes;
    return {
      status: 200 as const,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="import-errors.csv"`,
        "x-content-type-options": "nosniff",
        "content-length": String(body.length),
        "cache-control": "private, no-store",
        "content-security-policy": "default-src 'none'; sandbox",
      },
      body,
    };
  },
});

export const importErrorFileRoutes = [linkImportErrorFileRoute, openImportErrorFileRoute];
