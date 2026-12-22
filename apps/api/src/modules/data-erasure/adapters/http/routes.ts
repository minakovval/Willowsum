import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute } from "../../../../platform/http/route.ts";
import type { PublicContext } from "../../../../platform/http/route.ts";
import { checkPermission } from "../../../access-scope/index.ts";
import { SESSION_COOKIE } from "../../../identity/index.ts";
import { CLEAR_DATA_WORD } from "../../domain/index.ts";
import { clearDataService, erasureProblem } from "./services.ts";

/**
 * «Очистити всі дані» (NFR-12 / ACC-07; owner decision 2026-12-05): the caller's own space is erased and a fresh one
 * made, the account stays; no undo. The space is the session's (П-5): of the account's own spaces the start clears the
 * one `Willowsum-Space` names (ACC-08@accounts), membership checked, so another person's space can be neither named nor
 * cleared; the state and the retry are the account's and do not read the header. The routes are public in the sense of identity's profile: they read the
 * session cookie themselves (a step-up belongs to a session), then check the Owner role of the session's space.
 */
const MODULE = "data-erasure";
const FLAG = "data-erasure.clear-data";
const PUBLIC =
  "The step-up confirmation belongs to the session, so the route reads the session cookie itself and checks the Owner role of the session's space";

function sessionToken(ctx: PublicContext): string {
  const value = ctx.http.sessionCookie(SESSION_COOKIE);
  if (value === undefined) throw new ApiProblem("UNAUTHENTICATED");
  return value;
}

const stateSchema = z.object({
  state: z.enum(["idle", "running", "completed"]),
  /** `true` only when the caller's request is dead (retries exhausted) and can be retried; `false` otherwise. */
  failed: z.boolean(),
  requestId: z.uuid().optional(),
  requestedAt: z.iso.datetime().optional(),
  /** `failed`: when the run died (retries exhausted). */
  failedAt: z.iso.datetime().optional(),
  completedAt: z.iso.datetime().optional(),
});

export const clearSpaceDataRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/space/clear-data",
  operationId: "clearSpaceData",
  summary: "Clear all data of the current space and keep the account (Owner; step-up; no undo)",
  access: { public: PUBLIC, flag: FLAG },
  bodyLimitBytes: 4 * 1024,
  problems: ["UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "STEP_UP_REQUIRED", "SPACE_SHARED"],
  request: {
    body: z.strictObject({
      /** The typed word «ВИДАЛИТИ» (owner decision 2026-12-05); any other text is a 400 before anything is spent. */
      confirmation: z.literal(CLEAR_DATA_WORD),
      /** The step-up confirmation of this session for `clear-data` (POST /v1/session/step-up), not older than 5 min. */
      stepUpToken: z.string().min(16).max(256),
    }),
  },
  response: {
    status: 200,
    description:
      "The request is recorded and the clearing runs in the background: the answer is «running». When it is done that space is gone and an account with no other space has a fresh empty one (a new key, EUR, the same time zone). 403 STEP_UP_REQUIRED when the confirmation is missing, used, older than 5 min or of another session or action; 403 FORBIDDEN when the caller is not the Owner of the space; 409 SPACE_SHARED when another member shares the space. A repeat while a request is running returns the same request",
    schema: z.object({ state: z.literal("running"), requestId: z.uuid(), requestedAt: z.iso.datetime() }),
  },
  handler: async ({ body }, ctx) => {
    const service = clearDataService(ctx);
    const token = sessionToken(ctx);
    const caller = await service.caller(token, ctx.http.requestedSpace);
    if (!caller) throw new ApiProblem("UNAUTHENTICATED");
    if (!caller.space) throw new ApiProblem("NOT_FOUND");
    const { householdId, role } = caller.space;
    // The role before the confirmation is spent: a member who may not clear keeps it.
    if (!checkPermission({ role, scoped: false }, "household.clear-data")) throw new ApiProblem("FORBIDDEN");
    // A refusal that does not depend on the confirmation comes before it is spent: the user keeps it (AC11).
    try {
      await service.check({ accountId: caller.accountId, householdId });
    } catch (error) {
      return erasureProblem(error);
    }
    const spent = await service.spendStepUp(token, body.stepUpToken);
    if (spent === "none") throw new ApiProblem("UNAUTHENTICATED");
    if (spent === "step-up-required") throw new ApiProblem("STEP_UP_REQUIRED");
    try {
      const request = await service.start({ accountId: caller.accountId, householdId });
      return { state: "running" as const, requestId: request.requestId, requestedAt: request.requestedAt };
    } catch (error) {
      return erasureProblem(error);
    }
  },
});

export const clearSpaceDataStatusRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/space/clear-data",
  operationId: "getClearSpaceDataStatus",
  summary: "The state of the caller's latest «clear all data»: none, running (with `failed`) or completed",
  access: { public: PUBLIC, flag: FLAG },
  problems: ["UNAUTHENTICATED"],
  response: {
    status: 200,
    description:
      "`idle` — nothing was requested; `running` — the space is being cleared (queued or running; the UI shows «виконується» and asks again); `failed: true` (with `state: running`) — the run is dead, its retries are exhausted (the UI shows the error and «Повторити» → POST /v1/space/clear-data/retry), `false` otherwise; `completed` — done, the account has its fresh space. 500 INTERNAL when the process has no erasure services (the erasure log folder, `WS_ERASURE_LOG_DIR`, is not configured; `pnpm local:dev` sets it): a configuration fault, not a switch — 503 MODULE_UNAVAILABLE is only for the function switched off by its flag",
    schema: stateSchema,
  },
  handler: async (_input, ctx) => {
    const service = clearDataService(ctx);
    const caller = await service.caller(sessionToken(ctx));
    // During the run the old space is already gone: the account alone is enough to answer.
    if (!caller) throw new ApiProblem("UNAUTHENTICATED");
    return await service.status(caller.accountId);
  },
});

export const retryClearSpaceDataRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/space/clear-data/retry",
  operationId: "retryClearSpaceData",
  summary: "Put the dead run of the caller's latest «clear all data» back in the queue (no new step-up)",
  access: { public: PUBLIC, flag: FLAG },
  problems: ["UNAUTHENTICATED", "FORBIDDEN", "CLEAR_NOTHING_TO_RETRY"],
  response: {
    status: 200,
    description:
      "The dead run of the caller's latest request is queued again; the answer is «running». It needs no new step-up: it only finishes a deletion that was already confirmed, in the spaces the request already holds. 409 CLEAR_NOTHING_TO_RETRY when no run of the latest request is dead; 403 FORBIDDEN when the caller is a member of a space but not its Owner",
    schema: z.object({ state: z.literal("running") }),
  },
  handler: async (_input, ctx) => {
    const service = clearDataService(ctx);
    const caller = await service.caller(sessionToken(ctx));
    if (!caller) throw new ApiProblem("UNAUTHENTICATED");
    // A run that died after its key went leaves the account with no space; the request holds the Owner who confirmed
    // it, and only that account's own request is read. With a space the Owner role is checked as for the start.
    if (caller.space && !checkPermission({ role: caller.space.role, scoped: false }, "household.clear-data"))
      throw new ApiProblem("FORBIDDEN");
    try {
      await service.retry(caller.accountId);
    } catch (error) {
      return erasureProblem(error);
    }
    return { state: "running" as const };
  },
});

export const dataErasureRoutes = [clearSpaceDataRoute, clearSpaceDataStatusRoute, retryClearSpaceDataRoute];
