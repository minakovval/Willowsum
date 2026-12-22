import { z } from "zod";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import { openDraft, viewDraft, type DraftView } from "../../application/index.ts";
import { batchSchema, guarded, owner, presentBatch } from "./routes.ts";
import { handOffNow, importSessionsServices } from "./services.ts";
import { inSpace } from "./space.ts";
import { batchesTx } from "../db/store.ts";
import { currentDraftStep, moveDraftStep } from "../../application/draft-step.ts";
import { DRAFT_STEPS, type DraftStep } from "../../domain/draft-step.ts";
import { draftStepTx } from "../db/draft-step.ts";

/**
 * The import draft (IMP-01@main-flows FR 9): the space's one unapplied batch, shown and opened by the user who started
 * it only. Another user's draft is no draft to them: `null` / 404, as if none existed.
 */
const MODULE = "import-sessions";
const FEATURE = "data.import";

const draftSchema = z.object({
  /** The draft's batch (its id continues the import: `GET /v1/import/batches/{id}`). */
  batch: batchSchema,
  /** When the draft is deleted with its originals if it is not opened before (30 days after the last opening). */
  deleteAt: z.string(),
  /** The last 3 days before `deleteAt`: the «Продовжити імпорт» banner says the day. */
  warnsOfDeletion: z.boolean(),
  /** IMP-08@main-flows FR 2, AC22: the wizard step the draft was left on («Продовжити імпорт» opens it). */
  step: z.enum(DRAFT_STEPS),
});

const present = (
  v: DraftView,
  step: DraftStep,
  principal: ProtectedContext["principal"],
): z.input<typeof draftSchema> => ({
  step,
  batch: presentBatch(v.batch, v.files, principal),
  deleteAt: v.deleteAt.toISOString(),
  warnsOfDeletion: v.warns,
});

export const getImportDraftRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/draft",
  operationId: "getImportDraft",
  summary:
    "The caller's import draft (IMP-01@main-flows FR 9): the space's one unapplied batch, if the caller started it; null otherwise (another user's draft is never shown)",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description: "The draft or null",
    schema: z.object({ draft: draftSchema.nullable() }),
  },
  handler: async (_input, ctx) => {
    owner(ctx);
    const { deps } = importSessionsServices(ctx);
    const read = await inSpace(ctx, async (q) => {
      const view = await viewDraft(deps, batchesTx(q), ctx.principal.userId);
      return view && { view, step: await currentDraftStep(draftStepTx(q), view.batch.id) };
    });
    return { draft: read ? present(read.view, read.step, ctx.principal) : null };
  },
});

export const openImportDraftRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/draft/open",
  operationId: "openImportDraft",
  summary:
    "Opens the caller's import draft (IMP-01@main-flows FR 9): «Продовжити імпорт», or «the same file again» with the SHA-256 of the files the user chose — the draft opens when one of them is its file; its 30 days start again",
  access: { permission: "household.data.write", feature: FEATURE },
  request: {
    body: z
      .object({
        contentSha256: z
          .array(z.string().regex(/^[0-9a-f]{64}$/))
          .max(50)
          .optional(),
      })
      .strict(),
  },
  response: {
    status: 200,
    description: "The draft, and whether the given files matched it",
    schema: z.object({ draft: draftSchema, matched: z.boolean() }),
  },
  handler: async ({ body }, ctx) => {
    owner(ctx);
    const { deps, audit } = importSessionsServices(ctx);
    const { householdId, userId } = ctx.principal;
    const { result, handOffs, step } = await guarded(() =>
      inSpace(ctx, async (q) => {
        const opened = await openDraft(deps, batchesTx(q), userId, body.contentSha256);
        return { ...opened, step: await currentDraftStep(draftStepTx(q), opened.result.view.batch.id) };
      }),
    );
    await handOffNow(audit, householdId, handOffs);
    return { draft: present(result.view, step, ctx.principal), matched: result.matched };
  },
});

export const moveImportDraftStepRoute = defineRoute({
  module: MODULE,
  method: "PUT",
  path: "/v1/import/draft/step",
  operationId: "moveImportDraftStep",
  summary:
    "Keeps the caller's import draft on the wizard step they moved to (IMP-08@main-flows FR 2, AC22); another user's draft, an applied or unknown batch is 404",
  access: { permission: "household.data.write", feature: FEATURE },
  request: { body: z.object({ batchId: z.uuid(), step: z.enum(DRAFT_STEPS) }).strict() },
  response: {
    status: 200,
    description: "The step the draft is on now",
    schema: z.object({ batchId: z.uuid(), step: z.enum(DRAFT_STEPS) }),
  },
  handler: async ({ body }, ctx) => {
    owner(ctx);
    const { deps } = importSessionsServices(ctx);
    const step = await guarded(() =>
      inSpace(ctx, (q) =>
        moveDraftStep(deps, batchesTx(q), draftStepTx(q), ctx.principal.userId, body.batchId, body.step),
      ),
    );
    return { batchId: body.batchId, step };
  },
});

export const importDraftRoutes = [getImportDraftRoute, openImportDraftRoute, moveImportDraftStepRoute];
