import { newIdempotencyKey, type paths } from "@willowsum/api-contract";
import type { DataListField, DataListState, SavedViewItem, SaveResult } from "@willowsum/ui";
import { isUnavailable, outcome, type useAuthApi } from "../auth/api.ts";

type Api = ReturnType<typeof useAuthApi>;
export type ListKey = NonNullable<paths["/v1/saved-views"]["get"]["parameters"]["query"]>["list"];
type Wire = paths["/v1/saved-views"]["post"]["requestBody"]["content"]["application/json"]["state"];
export type WireView =
  paths["/v1/saved-views"]["get"]["responses"]["200"]["content"]["application/json"]["views"][number];

/** DAT-01@accounts FR 7: the list's state as the saved-views contract keeps it (visible columns in order). */
export function toWire(state: DataListState, fields: readonly DataListField[]): Wire {
  const filters: Wire["filters"] = {};
  for (const [key, values] of Object.entries(state.filters))
    if (values.length > 0) filters[key] = [...values];
  return {
    mode: state.mode,
    sort: state.sort,
    filters,
    columns: fields.filter((f) => !state.hidden.includes(f.key)).map((f) => ({ key: f.key, width: null })),
  };
}

/**
 * The saved state back as a list state. A filter value that is not a list of texts is not one this list writes and is
 * left out; the keys that the schema no longer has are cleaned by `reconcileState` and by `unknownColumns`.
 */
export function fromWire(
  wire: Wire,
  fields: readonly DataListField[],
): { state: DataListState; unknownColumns: string[] } {
  const keys = new Set(fields.map((f) => f.key));
  const shown = new Set(wire.columns.map((c) => c.key));
  const filters: Record<string, readonly string[]> = {};
  for (const [key, value] of Object.entries(wire.filters)) if (Array.isArray(value)) filters[key] = value;
  return {
    state: {
      mode: wire.mode,
      sort: wire.sort,
      filters,
      // a view that lists no columns at all keeps the defaults
      hidden: wire.columns.length === 0 ? [] : fields.filter((f) => !shown.has(f.key)).map((f) => f.key),
    },
    unknownColumns: wire.columns.map((c) => c.key).filter((k) => !keys.has(k)),
  };
}

export const toItem = (v: WireView, fields: readonly DataListField[]): SavedViewItem => ({
  id: v.id,
  name: v.name,
  isDefault: v.isDefault,
  state: fromWire(v.state, fields).state,
});

const result = (o: Awaited<ReturnType<typeof outcome<unknown>>>): SaveResult => {
  if (o.ok) return "ok";
  if (o.kind === "problem" && o.problem.code === "SAVED_VIEW_NAME_TAKEN") return "taken";
  if (o.kind === "problem" && o.problem.code === "LIMIT_REACHED") return "limit";
  return "error";
};

export async function listViews(api: Api, list: ListKey) {
  const o = await outcome(api.GET("/v1/saved-views", { params: { query: { list } } }));
  return o.ok
    ? { kind: "ready" as const, views: o.data.views }
    : { kind: isUnavailable(o) ? ("off" as const) : ("error" as const) };
}

export async function createView(api: Api, list: ListKey, name: string, state: Wire): Promise<SaveResult> {
  return result(
    await outcome(
      api.POST("/v1/saved-views", {
        params: { header: { "Idempotency-Key": newIdempotencyKey() } },
        body: { list, name, state },
      }),
    ),
  );
}

/** `version` is the one the list last read; a stale one is a 409 and the list reloads before the next try. */
export async function patchView(
  api: Api,
  id: string,
  version: number,
  change: { name?: string; state?: Wire; isDefault?: boolean },
): Promise<SaveResult> {
  return result(
    await outcome(
      api.PATCH("/v1/saved-views/{viewId}", {
        params: { path: { viewId: id } },
        body: { version, ...change },
      }),
    ),
  );
}

export async function removeView(api: Api, id: string): Promise<SaveResult> {
  return result(await outcome(api.DELETE("/v1/saved-views/{viewId}", { params: { path: { viewId: id } } })));
}

/** FR 9: the user's own columns of the list (not the space's); `null` until the user has chosen. */
export async function readColumns(api: Api, list: ListKey) {
  const o = await outcome(api.GET("/v1/list-columns/{list}", { params: { path: { list } } }));
  return o.ok ? { columns: o.data.columns, version: o.data.version } : null;
}

export async function writeColumns(api: Api, list: ListKey, columns: Wire["columns"], version: number) {
  const o = await outcome(
    api.PUT("/v1/list-columns/{list}", { params: { path: { list } }, body: { columns, version } }),
  );
  return o.ok ? o.data.version : null;
}
