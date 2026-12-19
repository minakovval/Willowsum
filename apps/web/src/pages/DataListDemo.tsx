import { useState } from "react";
import { useT } from "@willowsum/i18n";
import {
  DataList,
  EMPTY_DATA_LIST_STATE,
  type DataListField,
  type DataListRecord,
  type DataListState,
  type SavedViewItem,
  type SavedViewsController,
} from "@willowsum/ui";

/**
 * DAT-01@accounts + CMP-32@accounts in the design-system gallery: the universal list on synthetic records, with an
 * in-memory saved-views controller; the states (loading, error, empty, a view with a deleted attribute) as cases.
 */
const KINDS = ["wine", "art", "wine", "art"] as const;

export function DataListDemo() {
  const t = useT();
  const fields: DataListField[] = [
    { key: "name", label: t("gallery.datalist.col.name"), sortable: true, required: true },
    {
      key: "kind",
      label: t("gallery.datalist.col.kind"),
      filter: [
        { value: "wine", label: t("gallery.datalist.kind.wine") },
        { value: "art", label: t("gallery.datalist.kind.art") },
      ],
    },
    { key: "note", label: t("gallery.datalist.col.note"), optional: true },
  ];
  const records: DataListRecord[] = KINDS.map((kind, i) => {
    const name = t(`gallery.datalist.item.${i + 1}` as "gallery.datalist.item.1");
    return {
      id: String(i),
      label: name,
      values: { name, kind },
      cells: { name, kind: t(`gallery.datalist.kind.${kind}`), note: t("gallery.datalist.note") },
      card: { title: name, meta: t(`gallery.datalist.kind.${kind}`) },
    };
  });
  const [state, setState] = useState<DataListState>({ ...EMPTY_DATA_LIST_STATE, hidden: ["note"] });
  const [views, setViews] = useState<SavedViewItem[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const controller: SavedViewsController = {
    views,
    active: views.find((v) => v.id === active) ?? null,
    onApply: (v) => {
      setState(v.state);
      setActive(v.id);
    },
    onSave: (name, s) => {
      if (views.some((v) => v.name === name)) return Promise.resolve("taken");
      const id = `v${views.length + 1}`;
      setViews([...views, { id, name, isDefault: false, state: s }]);
      setActive(id);
      return Promise.resolve("ok");
    },
    onUpdate: (id, s) => {
      setViews(views.map((v) => (v.id === id ? { ...v, state: s } : v)));
      return Promise.resolve("ok");
    },
    onRename: (id, name) => {
      setViews(views.map((v) => (v.id === id ? { ...v, name } : v)));
      return Promise.resolve("ok");
    },
    onDefault: (id) => {
      setViews(views.map((v) => ({ ...v, isDefault: v.id === id })));
      return Promise.resolve("ok");
    },
    onDelete: (id) => {
      setViews(views.filter((v) => v.id !== id));
      setActive(null);
      return Promise.resolve("ok");
    },
  };
  const empty = { title: t("gallery.datalist.empty.title"), text: t("gallery.datalist.empty.text") };
  const label = t("gallery.datalist.label");
  const noop = () => undefined;
  const fixed = {
    label,
    fields,
    empty,
    onState: noop,
    state: { ...EMPTY_DATA_LIST_STATE, hidden: ["note"] },
  };
  return (
    <div className="ws-card" data-case="datalist">
      <DataList
        label={label}
        fields={fields}
        records={records}
        state={state}
        onState={setState}
        empty={empty}
        savedViews={controller}
      />
      <h3>{t("gallery.datalist.case.dropped")}</h3>
      <div data-case="datalist-dropped">
        <DataList {...fixed} records={records} dropped={[t("gallery.datalist.dropped.name")]} />
      </div>
      <h3>{t("gallery.datalist.case.loading")}</h3>
      <div data-case="datalist-loading">
        <DataList {...fixed} records={records} status="loading" />
      </div>
      <h3>{t("gallery.datalist.case.error")}</h3>
      <div data-case="datalist-error">
        <DataList {...fixed} records={records} status="error" onRetry={noop} />
      </div>
      <h3>{t("gallery.datalist.case.empty")}</h3>
      <div data-case="datalist-empty">
        <DataList {...fixed} records={[]} />
      </div>
    </div>
  );
}
