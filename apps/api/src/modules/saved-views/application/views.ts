import { checkName, nameKey, type Column, type ListKey, type ViewState } from "../domain/index.ts";

/**
 * Saved views (DAT-01@accounts FR 7) and the user's columns of a list (FR 9). Every use case works for one caller — a
 * user in a space — and sees only that user's rows: another user's view is «not found», as if it did not exist
 * (ARC-07, 00-general «Область доступу»), and another space's rows are hidden by the row policy too (ARC-03).
 * Each change writes its audit entry inside the module's transaction, before the commit (П-10).
 */

/** Who acts: the session's space and account (П-5); never taken from the request. */
export interface Caller {
  readonly householdId: string;
  readonly accountId: string;
}

export interface StoredView {
  readonly id: string;
  readonly list: ListKey;
  readonly name: string;
  readonly state: ViewState;
  readonly isDefault: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StoredColumns {
  readonly id: string;
  readonly list: ListKey;
  readonly columns: readonly Column[];
  readonly version: number;
}

/** The module's tables inside one household transaction (adapters/db/store.ts). Every call names the caller. */
export interface SavedViewsTx {
  /** The caller's views of the list, oldest first. */
  views(caller: Caller, list: ListKey): Promise<StoredView[]>;
  /** The caller's view; null when it is not the caller's or does not exist. */
  view(caller: Caller, id: string): Promise<StoredView | null>;
  /** The caller's view, locked for a change; null when it is not the caller's or does not exist. */
  lockView(caller: Caller, id: string): Promise<StoredView | null>;
  /** Serialises the changes of one caller's list (the count bound and the one default). */
  lockList(caller: Caller, list: ListKey): Promise<void>;
  nameTaken(caller: Caller, list: ListKey, key: string, exceptId: string | null): Promise<boolean>;
  insertView(caller: Caller, view: NewView): Promise<StoredView>;
  updateView(caller: Caller, id: string, change: ViewRow): Promise<StoredView>;
  deleteView(caller: Caller, id: string): Promise<void>;
  /** Clears «типовий» of the caller's other views of the list; returns the ids it cleared. */
  clearDefault(caller: Caller, list: ListKey, exceptId: string | null): Promise<string[]>;
  columns(caller: Caller, list: ListKey, lock: boolean): Promise<StoredColumns | null>;
  saveColumns(
    caller: Caller,
    list: ListKey,
    id: string,
    columns: readonly Column[],
    version: number,
  ): Promise<StoredColumns>;
}

export interface ViewRow {
  readonly name: string;
  readonly nameKey: string;
  readonly state: ViewState;
  readonly isDefault: boolean;
}

export interface NewView extends ViewRow {
  readonly id: string;
  readonly list: ListKey;
}

type Fields = Readonly<Record<string, string | null>>;

/** The space's audit log (П-10): who, the entity, each field before and after. */
export interface SavedViewsAudit {
  changed(
    caller: Caller,
    entity: { type: "saved-views.view" | "saved-views.list-columns"; id: string },
    action: "create" | "update" | "delete",
    before: Fields | null,
    after: Fields | null,
  ): Promise<void>;
}

export interface SavedViewsDeps {
  readonly audit: SavedViewsAudit;
  readonly newId: () => string;
  /** Saved views per user per list (NFR-15 FR 17, `TECHNICAL_LIMITS.savedViewsPerList`). */
  readonly viewsPerList: number;
}

export type Result<T> =
  | { kind: "ok"; value: T }
  | { kind: "invalid"; field: string; issue: string }
  | { kind: "not-found" }
  | { kind: "name-taken" }
  | { kind: "limit"; limit: number }
  | { kind: "conflict"; version: number };

const ok = <T>(value: T): Result<T> => ({ kind: "ok", value });

/** What the log shows of a view: the name, the list, «типовий» and each part of the state as JSON. */
function viewFields(v: { list: ListKey; name: string; state: ViewState; isDefault: boolean }): Fields {
  return {
    list: v.list,
    name: v.name,
    isDefault: String(v.isDefault),
    filters: JSON.stringify(v.state.filters),
    sort: JSON.stringify(v.state.sort),
    columns: JSON.stringify(v.state.columns),
    mode: v.state.mode,
  };
}

export async function listViews(tx: SavedViewsTx, caller: Caller, list: ListKey): Promise<StoredView[]> {
  return tx.views(caller, list);
}

/** «Зберегти вигляд» (FR 7, AC1): a new view of the list with its name; «типовий» if asked. */
export async function createView(
  deps: SavedViewsDeps,
  tx: SavedViewsTx,
  caller: Caller,
  input: { list: ListKey; name: string; state: ViewState; isDefault: boolean },
): Promise<Result<StoredView>> {
  const name = checkName(input.name);
  if (name.kind === "invalid") return { kind: "invalid", field: "name", issue: name.issue };
  await tx.lockList(caller, input.list);
  const existing = await tx.views(caller, input.list);
  if (existing.length + 1 > deps.viewsPerList) return { kind: "limit", limit: deps.viewsPerList };
  const key = nameKey(name.name);
  if (await tx.nameTaken(caller, input.list, key, null)) return { kind: "name-taken" };
  if (input.isDefault) await unsetDefaults(deps, tx, caller, input.list, null);
  const view = await tx.insertView(caller, {
    id: deps.newId(),
    list: input.list,
    name: name.name,
    nameKey: key,
    state: input.state,
    isDefault: input.isDefault,
  });
  await deps.audit.changed(
    caller,
    { type: "saved-views.view", id: view.id },
    "create",
    null,
    viewFields(view),
  );
  return ok(view);
}

/** «Перейменувати», «Зробити типовим» and saving the list's current state into the view (FR 7, AC1). */
export async function updateView(
  deps: SavedViewsDeps,
  tx: SavedViewsTx,
  caller: Caller,
  id: string,
  change: { version: number; name?: string; state?: ViewState; isDefault?: boolean },
): Promise<Result<StoredView>> {
  // The list's lock before the row's, as «Зберегти вигляд» takes them, when the view may take a name or the default.
  if (change.isDefault === true || change.name !== undefined) {
    const seen = await tx.view(caller, id);
    if (!seen) return { kind: "not-found" };
    await tx.lockList(caller, seen.list);
  }
  const stored = await tx.lockView(caller, id);
  if (!stored) return { kind: "not-found" };
  if (stored.version !== change.version) return { kind: "conflict", version: stored.version };
  let name = stored.name;
  if (change.name !== undefined) {
    const checked = checkName(change.name);
    if (checked.kind === "invalid") return { kind: "invalid", field: "name", issue: checked.issue };
    name = checked.name;
  }
  const key = nameKey(name);
  if (key !== nameKey(stored.name) && (await tx.nameTaken(caller, stored.list, key, id)))
    return { kind: "name-taken" };
  const isDefault = change.isDefault ?? stored.isDefault;
  if (isDefault && !stored.isDefault) await unsetDefaults(deps, tx, caller, stored.list, id);
  const state = change.state ?? stored.state;
  const updated = await tx.updateView(caller, id, { name, nameKey: key, state, isDefault });
  await deps.audit.changed(
    caller,
    { type: "saved-views.view", id },
    "update",
    viewFields(stored),
    viewFields(updated),
  );
  return ok(updated);
}

/** «Видалити» (FR 7, AC1): the view leaves the menu; the list itself is not changed. */
export async function deleteView(
  deps: SavedViewsDeps,
  tx: SavedViewsTx,
  caller: Caller,
  id: string,
): Promise<Result<{ deleted: true }>> {
  const stored = await tx.lockView(caller, id);
  if (!stored) return { kind: "not-found" };
  await tx.deleteView(caller, id);
  await deps.audit.changed(caller, { type: "saved-views.view", id }, "delete", viewFields(stored), null);
  return ok({ deleted: true });
}

/** Another view of the list loses «типовий» when this one gets it: one default per user and list. */
async function unsetDefaults(
  deps: SavedViewsDeps,
  tx: SavedViewsTx,
  caller: Caller,
  list: ListKey,
  exceptId: string | null,
): Promise<void> {
  for (const cleared of await tx.clearDefault(caller, list, exceptId))
    await deps.audit.changed(
      caller,
      { type: "saved-views.view", id: cleared },
      "update",
      { isDefault: "true" },
      { isDefault: "false" },
    );
}

/** FR 9: the caller's columns of the list; null — not set yet (the list shows its own columns). */
export async function readColumns(
  tx: SavedViewsTx,
  caller: Caller,
  list: ListKey,
): Promise<StoredColumns | null> {
  return tx.columns(caller, list, false);
}

/**
 * FR 9, FR 11: the caller chooses the columns of the list and their widths; they are the caller's own, never the
 * space's. `version` is the one read (0 when none was saved yet): a stale write is 409.
 */
export async function saveColumns(
  deps: SavedViewsDeps,
  tx: SavedViewsTx,
  caller: Caller,
  list: ListKey,
  columns: readonly Column[],
  version: number,
): Promise<Result<StoredColumns>> {
  await tx.lockList(caller, list);
  const stored = await tx.columns(caller, list, true);
  const current = stored?.version ?? 0;
  if (current !== version) return { kind: "conflict", version: current };
  const saved = await tx.saveColumns(caller, list, stored?.id ?? deps.newId(), columns, current + 1);
  await deps.audit.changed(
    caller,
    { type: "saved-views.list-columns", id: saved.id },
    stored ? "update" : "create",
    stored ? { list, columns: JSON.stringify(stored.columns) } : null,
    { list, columns: JSON.stringify(saved.columns) },
  );
  return ok(saved);
}
