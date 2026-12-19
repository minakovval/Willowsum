import type { ReactNode } from "react";
import type { ListRowProps } from "../list/ListRow.tsx";
import type { MenuItem } from "../shell/MenuButton.tsx";

/** DAT-01@accounts FR 2: «Картки» (the default) or «Таблиця». */
export type DataListMode = "cards" | "table";
export type DataListDirection = "asc" | "desc";

/** One column of a list's schema; a new asset type adds its attributes as more of these (FR 1). */
export interface DataListField {
  /** A key of the list's schema; it is what a saved view remembers. */
  key: string;
  label: string;
  type?: "text" | "amount" | "badge" | undefined;
  /** The heading is a button that sorts (FR 3). */
  sortable?: boolean | undefined;
  /** The values the filter row offers («Вид: Кредит, Картка»); no options — the field has no filter (FR 4). */
  filter?: readonly { readonly value: string; readonly label: string }[] | undefined;
  /** A column the ColumnPicker never hides (the name). */
  required?: boolean | undefined;
  /** Shown only when the user adds it (FR 11, custom columns). */
  optional?: boolean | undefined;
  width?: string | undefined;
}

/** One record of a list: the raw `values` filter and sort, the `cells` are drawn, `card` is its «Картки» form. */
export interface DataListRecord {
  id: string;
  /** The record's name: the accessible name of the row. */
  label: string;
  values: Readonly<Record<string, string | number | null>>;
  cells: Readonly<Record<string, ReactNode>>;
  card: Omit<ListRowProps, "loading" | "className">;
  /** «…» «Ще дії» at the end of the row. */
  actions?: readonly MenuItem[] | undefined;
}

/** What a saved view keeps (DAT-01@accounts FR 7): the filters, the sort, the hidden columns and the mode. */
export interface DataListState {
  mode: DataListMode;
  filters: Readonly<Record<string, readonly string[]>>;
  sort: { key: string; direction: DataListDirection } | null;
  /** Keys of the columns that are off. */
  hidden: readonly string[];
}

export const EMPTY_DATA_LIST_STATE: DataListState = { mode: "cards", filters: {}, sort: null, hidden: [] };

/** The columns a list shows when the user has not chosen: all but the optional ones. */
export const defaultHidden = (fields: readonly DataListField[]): string[] =>
  fields.filter((f) => f.optional).map((f) => f.key);

/** «Фільтри · N»: the number of filters that hold at least one value. */
export const activeFilterCount = (state: DataListState): number =>
  Object.values(state.filters).filter((v) => v.length > 0).length;

/** The same state: the order of keys and empty filters do not count (the badge «Незбережені зміни»). */
export function sameState(a: DataListState, b: DataListState): boolean {
  const norm = (s: DataListState) =>
    JSON.stringify({
      mode: s.mode,
      filters: Object.keys(s.filters)
        .filter((k) => (s.filters[k] ?? []).length > 0)
        .sort()
        .map((k) => [k, [...(s.filters[k] ?? [])].sort()]),
      sort: s.sort,
      hidden: [...s.hidden].sort(),
    });
  return norm(a) === norm(b);
}

/**
 * DAT-01@accounts EC2: a condition on an attribute that the schema no longer has is switched off, the rest works.
 * `dropped` names the keys that were switched off (filters, sort, columns) for the warning.
 */
export function reconcileState(
  state: DataListState,
  fields: readonly DataListField[],
): { state: DataListState; dropped: string[] } {
  const known = new Set(fields.map((f) => f.key));
  const filterable = new Set(fields.filter((f) => f.filter).map((f) => f.key));
  const dropped: string[] = [];
  const filters: Record<string, readonly string[]> = {};
  for (const [key, values] of Object.entries(state.filters)) {
    if (values.length === 0) continue;
    if (filterable.has(key)) filters[key] = values;
    else dropped.push(key);
  }
  let sort = state.sort;
  if (sort && !fields.some((f) => f.key === sort!.key && f.sortable)) {
    dropped.push(sort.key);
    sort = null;
  }
  const hidden = state.hidden.filter((k) => known.has(k));
  return { state: { ...state, filters, sort, hidden }, dropped: [...new Set(dropped)] };
}

const compare = (a: string | number | null | undefined, b: string | number | null | undefined): number => {
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
};

/** The filters (every filter must match; a record without the attribute counts as «порожнє»), then the sort. */
export function applyDataListState(
  records: readonly DataListRecord[],
  state: DataListState,
): DataListRecord[] {
  const kept = records.filter((r) =>
    Object.entries(state.filters).every(
      ([key, wanted]) => wanted.length === 0 || wanted.includes(String(r.values[key] ?? "")),
    ),
  );
  const sort = state.sort;
  if (!sort) return kept;
  const sign = sort.direction === "asc" ? 1 : -1;
  // nulls stay last in both directions
  return [...kept].sort((a, b) => {
    const x = a.values[sort.key];
    const y = b.values[sort.key];
    if ((x ?? null) === null || (y ?? null) === null) return compare(x, y);
    return sign * compare(x, y);
  });
}

/** FR 3: the first press sorts ascending, the next one on the same column — descending. */
export function nextSort(current: DataListState["sort"], key: string): NonNullable<DataListState["sort"]> {
  return { key, direction: current?.key === key && current.direction === "asc" ? "desc" : "asc" };
}
