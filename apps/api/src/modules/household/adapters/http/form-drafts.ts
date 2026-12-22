import { z } from "zod";
import { requireWithinLimit, TECHNICAL_LIMITS } from "../../../../platform/http/limits.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import { openDraft, saveDraft, sealDraft, type DraftStamp } from "../../application/index.ts";
import { draftDepthAllowed, draftHasCardNumber, isDraftFormKey } from "../../domain/index.ts";
import { draftsTx } from "../db/form-drafts.ts";
import { householdServices } from "./services.ts";

/**
 * Drafts of unsaved forms (ACC-04@accounts FR 3, AC4, EC3). The author is the session's; the space is the one the
 * platform checked for this request (П-5, `Willowsum-Space`), so another member, space or account finds nothing
 * (404). A request never moves the idle deadline (only `POST /v1/session/refresh` does), so saving a draft does not prolong the session. The permission is
 * the one of writing records, for reading too: a read-only or scoped member has no draft to keep or restore. The
 * payload is never logged, audited or echoed in a problem.
 */
const MODULE = "household";
const access = {
  permission: "household.data.write",
  feature: "household.core",
  flag: "household.form-drafts",
} as const;

const formKey = z.string().max(80).refine(isDraftFormKey, { error: "unknown_form" });
const params = z.object({ formKey });

const stampShape = {
  formKey: z.string(),
  /** When this draft was last saved. */
  savedAt: z.iso.datetime(),
  /** Seven days after `savedAt`: it is not returned from then on. */
  expiresAt: z.iso.datetime(),
};

const present = (s: DraftStamp) => ({
  formKey: s.formKey,
  savedAt: s.savedAt.toISOString(),
  expiresAt: s.expiresAt.toISOString(),
});

function drafts(ctx: ProtectedContext) {
  const { keys, now } = householdServices(ctx);
  if (!keys) throw new ApiProblem("INTERNAL");
  const author = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
  return { keys, now: now(), author };
}

export const saveFormDraftRoute = defineRoute({
  module: MODULE,
  method: "PUT",
  path: "/v1/form-drafts/{formKey}",
  operationId: "saveFormDraft",
  summary:
    "Keep the draft of an unsaved form; saving again replaces it. Never send passwords, codes or tokens. Over 100 KiB or 20 drafts: LIMIT_REACHED, nothing is stored or removed",
  access,
  bodyLimitBytes: 2 * TECHNICAL_LIMITS.draftBytes,
  problems: ["LIMIT_REACHED"],
  request: {
    params,
    body: z
      .object({
        /** The form's fields, a JSON object of at most 100 KiB; never a password, a one-time code or a token. */
        payload: z.record(z.string(), z.unknown()).refine(draftDepthAllowed, { error: "payload_too_deep" }),
      })
      .strict(),
  },
  response: { status: 200, description: "Saved", schema: z.object(stampShape) },
  handler: async ({ params: p, body }, ctx) => {
    const { keys, now, author } = drafts(ctx);
    if (draftHasCardNumber(p.formKey, body.payload))
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "body", path: "payload", issue: "card_number_not_allowed" }],
      });
    const json = JSON.stringify(body.payload);
    requireWithinLimit(Buffer.byteLength(json, "utf8"), TECHNICAL_LIMITS.draftBytes);
    const sealed = await sealDraft(keys, author, p.formKey, json);
    const limit = TECHNICAL_LIMITS.draftsPerUser;
    const saved = await ctx.inHousehold((q) => saveDraft(draftsTx(q), author, p.formKey, sealed, now, limit));
    if (!saved) throw new ApiProblem("LIMIT_REACHED", { extensions: { limit } });
    return present(saved);
  },
});

export const listFormDraftsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/form-drafts",
  operationId: "listFormDrafts",
  summary: "The caller's own drafts in this space, newest first, without their contents",
  access,
  response: {
    status: 200,
    description: "At most 20 drafts",
    schema: z.object({ drafts: z.array(z.object(stampShape)).max(TECHNICAL_LIMITS.draftsPerUser) }),
  },
  handler: async (_input, ctx) => {
    const { now, author } = drafts(ctx);
    const list = await ctx.inHousehold((q) => draftsTx(q).list(author, new Date(now)));
    return { drafts: list.map(present) };
  },
});

export const getFormDraftRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/form-drafts/{formKey}",
  operationId: "getFormDraft",
  summary: "The caller's draft of one form, to restore it after signing in again",
  access,
  request: { params },
  response: {
    status: 200,
    description: "The draft",
    schema: z.object({ ...stampShape, payload: z.record(z.string(), z.unknown()) }),
  },
  handler: async ({ params: p }, ctx) => {
    const { keys, now, author } = drafts(ctx);
    const found = await ctx.inHousehold((q) => draftsTx(q).find(author, p.formKey, new Date(now)));
    if (!found) throw new ApiProblem("NOT_FOUND");
    return { ...present(found), payload: await openDraft(keys, author, p.formKey, found.sealed) };
  },
});

export const deleteFormDraftRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/form-drafts/{formKey}",
  operationId: "deleteFormDraft",
  summary: "Delete the caller's draft of a form, after the form was saved or discarded",
  access,
  request: { params },
  response: { status: 200, description: "Deleted", schema: z.object({ deleted: z.literal(true) }) },
  handler: async ({ params: p }, ctx) => {
    const { now, author } = drafts(ctx);
    const deleted = await ctx.inHousehold((q) => draftsTx(q).remove(author, p.formKey, new Date(now)));
    if (!deleted) throw new ApiProblem("NOT_FOUND");
    return { deleted: true as const };
  },
});

export const formDraftRoutes = [
  listFormDraftsRoute,
  getFormDraftRoute,
  saveFormDraftRoute,
  deleteFormDraftRoute,
];
