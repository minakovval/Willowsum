import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  defaultHidden,
  reconcileState,
  type DataListField,
  type DataListState,
  type SavedViewItem,
  type SavedViewsController,
} from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import {
  createView,
  fromWire,
  listViews,
  patchView,
  readColumns,
  removeView,
  toItem,
  toWire,
  writeColumns,
  type ListKey,
  type WireView,
} from "./savedViewsApi.ts";

const MODE_KEY = "ws.view.";
const COLUMNS_KEY = "ws.columns.";

const read = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // no storage: the choice lasts until the page is closed
  }
};

/** The state a list starts with: the remembered mode of this list (FR 2), the remembered columns, no filters. */
function initial(list: ListKey, fields: readonly DataListField[]): DataListState {
  let hidden = defaultHidden(fields);
  try {
    const saved: unknown = JSON.parse(read(COLUMNS_KEY + list) ?? "null");
    if (Array.isArray(saved))
      hidden = saved.filter(
        (k): k is string => typeof k === "string" && fields.some((f) => f.key === k && !f.required),
      );
  } catch {
    // an unreadable value: the defaults
  }
  return { mode: read(MODE_KEY + list) === "table" ? "table" : "cards", filters: {}, sort: null, hidden };
}

/**
 * DAT-01@accounts FR 2, FR 7, FR 9, EC2: the state of one list on a page. The mode is remembered per list, the hidden
 * columns per user (the server when the function `data.saved_views` is on, this browser otherwise), and the saved
 * views come from `/v1/saved-views`; without that function (404) the list has no menu and no badge. The default view
 * opens first; a view that names an attribute the schema no longer has is applied without it (`dropped`).
 */
export function useListView(list: ListKey, fields: readonly DataListField[]) {
  const api = useAuthApi();
  const [state, setStateRaw] = useState(() => initial(list, fields));
  const [views, setViews] = useState<{ item: SavedViewItem; version: number; wire: WireView }[] | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [dropped, setDropped] = useState<string[]>([]);
  const columns = useRef({ version: 0, ready: false });
  const touched = useRef(false);

  const setState = useCallback(
    (next: DataListState) => {
      touched.current = true;
      setStateRaw((prev) => {
        if (prev.mode !== next.mode) write(MODE_KEY + list, next.mode);
        if (prev.hidden.join() !== next.hidden.join()) {
          write(COLUMNS_KEY + list, JSON.stringify(next.hidden));
          if (columns.current.ready)
            void writeColumns(api, list, toWire(next, fields).columns, columns.current.version).then((v) => {
              if (v !== null) columns.current.version = v;
            });
        }
        return next;
      });
    },
    [api, list, fields],
  );

  const apply = useCallback(
    (item: SavedViewItem, unknownColumns: string[] = []) => {
      const r = reconcileState(item.state, fields);
      setStateRaw(r.state);
      setDropped([...r.dropped, ...unknownColumns]);
      setActive(item.id);
      write(MODE_KEY + list, r.state.mode);
    },
    [fields, list],
  );

  const load = useCallback(async () => {
    const r = await listViews(api, list);
    if (r.kind !== "ready") return null;
    return r.views.map((v) => ({ item: toItem(v, fields), version: v.version, wire: v }));
  }, [api, list, fields]);
  const reload = useCallback(async () => {
    const next = await load();
    setViews(next);
    return next;
  }, [load]);

  useEffect(() => {
    let live = true;
    void readColumns(api, list).then((c) => {
      if (!live || !c) return;
      columns.current = { version: c.version, ready: true };
      if (c.columns && !touched.current) {
        const shown = new Set(c.columns.map((x) => x.key));
        setStateRaw((s) => ({
          ...s,
          hidden: fields.filter((f) => !f.required && !shown.has(f.key)).map((f) => f.key),
        }));
      }
    });
    void load().then((next) => {
      if (!live) return;
      setViews(next);
      if (!next || touched.current) return;
      const first = next.find((v) => v.item.isDefault);
      if (first) apply(first.item, fromWire(first.wire.state, fields).unknownColumns);
    });
    return () => {
      live = false;
    };
    // the schema of a list is fixed for a page; the effect starts once per list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, list]);

  const versionOf = (id: string) => views?.find((v) => v.item.id === id)?.version ?? 0;
  const after = async <R extends string>(r: R): Promise<R> => {
    await reload();
    return r;
  };

  const savedViews: SavedViewsController | undefined = useMemo(() => {
    if (views === null) return undefined;
    return {
      views: views.map((v) => v.item),
      active: views.find((v) => v.item.id === active)?.item ?? null,
      onApply: (item) => apply(item),
      onSave: async (name, s) => {
        const r = await createView(api, list, name, toWire(s, fields));
        const next = await reload();
        const made = next?.find((v) => v.item.name === name);
        if (r === "ok" && made) setActive(made.item.id);
        return r;
      },
      onUpdate: async (id, s) => after(await patchView(api, id, versionOf(id), { state: toWire(s, fields) })),
      onRename: async (id, name) => after(await patchView(api, id, versionOf(id), { name })),
      onDefault: async (id) => after(await patchView(api, id, versionOf(id), { isDefault: true })),
      onDelete: async (id) => {
        const r = await removeView(api, id);
        if (r === "ok") setActive((a) => (a === id ? null : a));
        return after(r);
      },
    };
    // `after` and `versionOf` read the latest `views`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [views, active, api, list, fields, apply, reload]);

  return { state, setState, dropped, savedViews };
}
