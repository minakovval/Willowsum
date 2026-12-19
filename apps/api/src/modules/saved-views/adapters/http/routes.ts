import { z } from "zod";
import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import {
  createView,
  deleteView,
  listViews,
  readColumns,
  saveColumns,
  updateView,
  type Caller,
  type Result,
  type StoredView,
} from "../../application/index.ts";
import { columnsSchema, LIST_KEYS, NAME_MAX, viewStateSchema } from "../../domain/index.ts";
import { savedViewsTx } from "../db/store.ts";
import { savedViewsServices } from "./services.ts";

/**
 * Saved views of the lists (DAT-01@accounts FR 7, AC1 — the server part; wave 5 row 8) and the user's own columns of a
 * list with their widths (FR 9, FR 11). Both belong to the caller — a user in the session's space (П-5) — and to no one
 * else: another user's view and another space's view are «not found» (ARC-07), and nothing tells how many there are.
 * Reads need `household.data.read`; changes `household.data.write` (a scoped member is read-only and keeps no views in
 * this release). Behind the release flag `data.saved_views` (ships off) under the feature key of the same name; no plan
 * limit — the technical bound of 50 views per user per list is 422 LIMIT_REACHED (NFR-15 FR 17).
 */
const MODULE = "saved-views";
const FEATURE = "data.saved_views";
/** A view's state is at most 50 filters of 100 values: 64 KiB (the table's own bound). */
const BODY_LIMIT = 64 * 1024;

const list = z.enum(LIST_KEYS);
const name = z.string().max(NAME_MAX * 4);

const viewSchema = z.object({
  id: z.uuid(),
  list,
  name: z.string(),
  /** Filters, sorting, columns with widths and the display mode «Картки / Таблиця» (FR 7). */
  state: viewStateSchema,
  /** «Типовий» (FR 7): the list opens with it; at most one per user and list. */
  isDefault: z.boolean(),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const columnsResponse = z.object({
  list,
  /** null: the user has not chosen columns yet — the list shows its own. */
  columns: columnsSchema.nullable(),
  /** 0 until the first save; send it back with the next save. */
  version: z.number().int(),
});

const present = (v: StoredView): z.input<typeof viewSchema> => ({
  id: v.id,
  list: v.list,
  name: v.name,
  state: v.state,
  isDefault: v.isDefault,
  version: v.version,
  createdAt: v.createdAt,
  updatedAt: v.updatedAt,
});

function value<T>(result: Result<T>): T {
  switch (result.kind) {
    case "ok":
      return result.value;
    case "invalid":
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "body", path: result.field, issue: result.issue }],
      });
    case "not-found":
      throw new ApiProblem("NOT_FOUND");
    case "name-taken":
      throw new ApiProblem("SAVED_VIEW_NAME_TAKEN");
    case "limit":
      throw new ApiProblem("LIMIT_REACHED", { extensions: { limit: result.limit } });
    case "conflict":
      throw new ApiProblem("VERSION_CONFLICT", { extensions: { currentVersion: result.version } });
  }
}

/** The session's space and account (П-5): never a value of the request. */
const caller = (ctx: ProtectedContext): Caller => ({
  householdId: ctx.principal.householdId,
  accountId: ctx.principal.userId,
});

/** A write of two requests at once on one name: the unique index refuses the second as the check would. */
export async function inViews<T>(
  ctx: Pick<ProtectedContext, "inHousehold">,
  work: (q: HouseholdQueryRunner) => Promise<T>,
): Promise<T> {
  try {
    return await ctx.inHousehold(work);
  } catch (error) {
    const pg = error as { code?: string; constraint?: string };
    if (pg.code === "23505" && pg.constraint === "views_name") throw new ApiProblem("SAVED_VIEW_NAME_TAKEN");
    throw error;
  }
}

const viewParams = z.object({ viewId: z.uuid() });
const listParams = z.object({ list });

export const listSavedViewsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/saved-views",
  operationId: "listSavedViews",
  summary: "«Збережені вигляди» of one list: the caller's own views, oldest first (at most 50)",
  access: { permission: "household.data.read", feature: FEATURE },
  request: { query: z.object({ list }) },
  response: {
    status: 200,
    description: "The caller's views of the list",
    schema: z.object({ views: z.array(viewSchema) }),
  },
  handler: async ({ query }, ctx) => {
    const views = await ctx.inHousehold((q) => listViews(savedViewsTx(q), caller(ctx), query.list));
    return { views: views.map(present) };
  },
});

export const createSavedViewRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/saved-views",
  operationId: "createSavedView",
  summary: "«Зберегти вигляд» (FR 7): the list's filters, sorting, columns and display mode under a name",
  access: { permission: "household.data.write", feature: FEATURE },
  create: true,
  // A view is the caller's own: another account of the space never gets its stored response.
  idempotencyScope: "account",
  bodyLimitBytes: BODY_LIMIT,
  problems: ["SAVED_VIEW_NAME_TAKEN", "LIMIT_REACHED"],
  request: {
    body: z.object({ list, name, state: viewStateSchema, isDefault: z.boolean().optional() }).strict(),
  },
  response: { status: 201, description: "The new view", schema: viewSchema },
  handler: async ({ body }, ctx) => {
    const { deps } = savedViewsServices(ctx);
    const created = await inViews(ctx, (q) =>
      createView(deps, savedViewsTx(q), caller(ctx), {
        list: body.list,
        name: body.name,
        state: body.state,
        isDefault: body.isDefault ?? false,
      }),
    );
    return present(value(created));
  },
});

export const updateSavedViewRoute = defineRoute({
  module: MODULE,
  method: "PATCH",
  path: "/v1/saved-views/{viewId}",
  operationId: "updateSavedView",
  summary:
    "«Перейменувати», «Зробити типовим» or save the list's current state into the view (FR 7); another user's view is not found",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: BODY_LIMIT,
  problems: ["SAVED_VIEW_NAME_TAKEN", "VERSION_CONFLICT"],
  request: {
    params: viewParams,
    body: z
      .object({
        /** The version read: a change made since is 409 VERSION_CONFLICT. */
        version: z.number().int().min(1),
        name: name.optional(),
        state: viewStateSchema.optional(),
        /** true: the list opens with this view, the user's other default of the list stops being one; false: none. */
        isDefault: z.boolean().optional(),
      })
      .strict(),
  },
  response: { status: 200, description: "The view", schema: viewSchema },
  handler: async ({ params, body }, ctx) => {
    const { deps } = savedViewsServices(ctx);
    const updated = await inViews(ctx, (q) =>
      updateView(deps, savedViewsTx(q), caller(ctx), params.viewId, {
        version: body.version,
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.state !== undefined ? { state: body.state } : {}),
        ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}),
      }),
    );
    return present(value(updated));
  },
});

export const deleteSavedViewRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/saved-views/{viewId}",
  operationId: "deleteSavedView",
  summary: "«Видалити» a saved view (FR 7); another user's view is not found",
  access: { permission: "household.data.write", feature: FEATURE },
  request: { params: viewParams },
  response: { status: 200, description: "Deleted", schema: z.object({ deleted: z.literal(true) }) },
  handler: async ({ params }, ctx) => {
    const { deps } = savedViewsServices(ctx);
    return value(await ctx.inHousehold((q) => deleteView(deps, savedViewsTx(q), caller(ctx), params.viewId)));
  },
});

export const getListColumnsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/list-columns/{list}",
  operationId: "getListColumns",
  summary: "The caller's own columns of a list and their widths (FR 9): the user's, not the space's",
  access: { permission: "household.data.read", feature: FEATURE },
  request: { params: listParams },
  response: { status: 200, description: "The caller's columns", schema: columnsResponse },
  handler: async ({ params }, ctx) => {
    const stored = await ctx.inHousehold((q) => readColumns(savedViewsTx(q), caller(ctx), params.list));
    return { list: params.list, columns: stored ? [...stored.columns] : null, version: stored?.version ?? 0 };
  },
});

export const saveListColumnsRoute = defineRoute({
  module: MODULE,
  method: "PUT",
  path: "/v1/list-columns/{list}",
  operationId: "saveListColumns",
  summary: "Choose the columns of a list and their widths for the caller only (FR 9, FR 11)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 16 * 1024,
  problems: ["VERSION_CONFLICT"],
  request: {
    params: listParams,
    body: z
      .object({
        columns: columnsSchema,
        /** The version read (0 before the first save): a change made since is 409 VERSION_CONFLICT. */
        version: z.number().int().min(0),
      })
      .strict(),
  },
  response: { status: 200, description: "The caller's columns", schema: columnsResponse },
  handler: async ({ params, body }, ctx) => {
    const { deps } = savedViewsServices(ctx);
    const saved = value(
      await ctx.inHousehold((q) =>
        saveColumns(deps, savedViewsTx(q), caller(ctx), params.list, body.columns, body.version),
      ),
    );
    return { list: saved.list, columns: [...saved.columns], version: saved.version };
  },
});

export const savedViewsRoutes = [
  listSavedViewsRoute,
  createSavedViewRoute,
  updateSavedViewRoute,
  deleteSavedViewRoute,
  getListColumnsRoute,
  saveListColumnsRoute,
];
