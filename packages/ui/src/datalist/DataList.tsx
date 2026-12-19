import { useMemo, useRef, useState, type ReactNode } from "react";
import { formatNumber, useI18n } from "@willowsum/i18n";
import type { ColumnChoice } from "../columns/ColumnPicker.tsx";
import { FilterBar, FilterChecks, FilterRow, type FilterChipItem } from "../filter/FilterBar.tsx";
import { Pagination, type PageSize } from "../pagination/Pagination.tsx";
import { EmptyState } from "../states/EmptyState.tsx";
import { ErrorState } from "../states/ErrorState.tsx";
import { Skeleton } from "../skeleton/Skeleton.tsx";
import { TableTemplate } from "../templates/TableTemplate.tsx";
import { ListRowTemplate } from "../templates/ListRowTemplate.tsx";
import { Banner } from "../banner/Banner.tsx";
import { ListToolbar } from "../toolbar/ListToolbar.tsx";
import { ListToolbarControls } from "../toolbar/ListToolbarControls.tsx";
import type { ViewOption } from "../viewswitch/ViewSwitch.tsx";
import type { MenuItem } from "../shell/MenuButton.tsx";
import {
  activeFilterCount,
  applyDataListState,
  defaultHidden,
  nextSort,
  sameState,
  type DataListField,
  type DataListRecord,
  type DataListState,
} from "./dataListModel.ts";
import { SavedViewsBar, type SavedViewsController } from "./SavedViews.tsx";

export interface DataListProps {
  /** The list's name: the table's accessible name and the toolbar's. */
  label: string;
  fields: readonly DataListField[];
  records: readonly DataListRecord[];
  state: DataListState;
  onState: (next: DataListState) => void;
  status?: "ready" | "loading" | "error" | undefined;
  onRetry?: (() => void) | undefined;
  supportCode?: string | undefined;
  /** The empty list (no records at all): the explanation and the main action. */
  empty: { title: string; text: string; action?: { label: string; onClick: () => void } | undefined };
  /** The saved views of the list (FR 7); without it the list has no menu, no badge, no «Зберегти вигляд». */
  savedViews?: SavedViewsController | undefined;
  /** Keys switched off while a saved view was applied (EC2): the warning names them. */
  dropped?: readonly string[] | undefined;
  /** The row of totals over the list (FR 4): the count is the list's own, the total comes from the consumer. */
  total?: ReactNode;
}

/**
 * DAT-01@accounts FR 1, FR 2, FR 4, FR 7, FR 11, FR 12: one list for every entity. The toolbar has «Фільтри · N»
 * (rows from the schema), the saved views and the unsaved-changes badge, «Колонки» (table) and «Картки / Таблиця»;
 * the body is cards or a table that becomes cards below 520 px of its container (CMP-26). The consumer gives the
 * schema, the records and the state; filtering, sorting and paging of the records are done here.
 */
export function DataList(p: DataListProps) {
  const { t, locale } = useI18n();
  const { fields, state, onState } = p;
  const views: ViewOption[] = [
    { id: "cards", label: t("viewSwitch.cards"), icon: "card" },
    { id: "table", label: t("viewSwitch.table"), icon: "table" },
  ];
  const filterable = fields.filter((f) => f.filter);
  const [draft, setDraft] = useState(state.filters);
  const conditions = JSON.stringify([state.filters, state.sort]);
  // a new condition starts from the first page
  const [paging, setPaging] = useState({ key: conditions, page: 1 });
  const page = paging.key === conditions ? paging.page : 1;
  const setPage = (next: number) => setPaging({ key: conditions, page: next });
  const [pageSize, setPageSize] = useState<PageSize>(25);
  const listRef = useRef<HTMLDivElement>(null);
  const [announced, setAnnounced] = useState("");

  const shown = useMemo(() => applyDataListState(p.records, state), [p.records, state]);
  const preview = useMemo(
    () => applyDataListState(p.records, { ...state, filters: draft }).length,
    [p.records, state, draft],
  );
  const last = Math.max(1, Math.ceil(shown.length / pageSize));
  const at = Math.min(page, last);
  const pageRecords = shown.slice((at - 1) * pageSize, at * pageSize);

  const set = (patch: Partial<DataListState>) => onState({ ...state, ...patch });
  const baseline = p.savedViews?.active?.state ?? {
    mode: "cards" as const,
    filters: {},
    sort: null,
    hidden: defaultHidden(fields),
  };

  const columnChoices: ColumnChoice[] = fields.map((f) => ({
    key: f.key,
    label: f.label,
    required: f.required === true,
  }));
  const hidden = new Set(state.hidden);
  const columns = fields.map((f) => ({
    key: f.key,
    label: f.label,
    type: f.type ?? "text",
    ...(f.type === "amount" ? { align: "end" as const } : {}),
    ...(f.width ? { width: f.width } : {}),
    hidden: hidden.has(f.key),
    sortable: f.sortable === true,
  }));

  const pick = (key: string) => {
    const sort = nextSort(state.sort, key);
    set({ sort });
    const field = fields.find((f) => f.key === key);
    setAnnounced(
      t("datalist.sort.announce", {
        field: field?.label ?? key,
        direction: t(sort.direction === "asc" ? "datalist.sort.asc" : "datalist.sort.desc"),
      }),
    );
  };
  const sortItems: MenuItem[] = fields
    .filter((f) => f.sortable)
    .map((f) => ({
      id: f.key,
      label: f.label,
      icon: "sort" as const,
      checked: state.sort?.key === f.key,
      onSelect: () => pick(f.key),
    }));

  const chips: FilterChipItem[] = filterable.flatMap((f) => {
    const values = state.filters[f.key] ?? [];
    if (values.length === 0) return [];
    const text = values.map((v) => f.filter?.find((o) => o.value === v)?.label ?? v).join(", ");
    return [{ id: f.key, field: f.label, value: text, text: `${f.label}: ${text}` }];
  });
  const withoutFilter = (key: string) => {
    return Object.fromEntries(Object.entries(state.filters).filter(([k]) => k !== key));
  };

  const loading = p.status === "loading";
  const empty = p.status !== "error" && !loading && p.records.length === 0;
  // CMP-32 AC2: with an open saved view the badge means «differs from it»; without one only a filter or a sort counts
  // (the remembered mode and columns are the user's habit, not a change to save).
  const differs = p.savedViews?.active
    ? !sameState(state, baseline)
    : !sameState({ ...state, mode: baseline.mode, hidden: baseline.hidden }, baseline);
  const unsaved = !!p.savedViews && !loading && p.status !== "error" && differs;

  const toolbar = (
    <ListToolbar
      label={t("datalist.toolbar", { name: p.label })}
      status={announced || undefined}
      end={
        <ListToolbarControls
          views={views}
          view={state.mode}
          onView={(id) => set({ mode: id === "table" ? "table" : "cards" })}
          columns={columnChoices}
          hidden={hidden}
          onToggleColumn={(key, visible) =>
            set({ hidden: visible ? state.hidden.filter((k) => k !== key) : [...state.hidden, key] })
          }
          onResetColumns={() => set({ hidden: defaultHidden(fields) })}
          sort={{
            items: sortItems,
            current: state.sort
              ? (fields.find((f) => f.key === state.sort!.key)?.label ?? state.sort.key)
              : t("datalist.sort.none"),
            applied: state.sort !== null,
          }}
        />
      }
    >
      {filterable.length > 0 ? (
        <FilterBar
          count={activeFilterCount(state)}
          chips={chips}
          onRemove={(id) => set({ filters: withoutFilter(id) })}
          onOpen={() => setDraft(state.filters)}
          onApply={() => set({ filters: draft })}
          applyLabel={t("datalist.filters.show", { count: formatNumber(locale, String(preview)) })}
          onReset={() => set({ filters: {} })}
        >
          {filterable.map((f) => {
            const values = draft[f.key] ?? [];
            const names = values.map((v) => f.filter?.find((o) => o.value === v)?.label ?? v);
            return (
              <FilterRow
                key={f.key}
                label={f.label}
                summary={names.length > 0 ? names.join(", ") : t("datalist.filters.any")}
                unset={names.length === 0}
              >
                <FilterChecks
                  label={f.label}
                  options={f.filter ?? []}
                  value={values}
                  anyLabel={t("datalist.filters.any")}
                  onChange={(v) => setDraft((d) => ({ ...d, [f.key]: v }))}
                />
              </FilterRow>
            );
          })}
        </FilterBar>
      ) : null}
    </ListToolbar>
  );

  if (p.status === "error")
    return (
      <ErrorState
        text={t("datalist.error.text")}
        onRetry={p.onRetry ?? (() => undefined)}
        {...(p.supportCode ? { code: p.supportCode } : {})}
      />
    );
  if (empty)
    return (
      <EmptyState
        title={p.empty.title}
        text={p.empty.text}
        {...(p.empty.action ? { primary: p.empty.action } : {})}
      />
    );

  return (
    <section className="ws-datalist" aria-label={p.label} aria-busy={loading || undefined} ref={listRef}>
      {toolbar}
      {p.savedViews ? <SavedViewsBar controller={p.savedViews} state={state} unsaved={unsaved} /> : null}
      {p.dropped && p.dropped.length > 0 ? (
        <Banner
          tone="warning"
          title={t("datalist.dropped.title")}
          text={t("datalist.dropped", { names: p.dropped.join(", ") })}
        />
      ) : null}
      {loading ? (
        <Skeleton variant={state.mode === "table" ? "row" : "block"} lines={4} />
      ) : (
        <>
          {p.total ? <div className="ws-datalist__total">{p.total}</div> : null}
          {shown.length === 0 ? (
            <EmptyState
              title={t("datalist.none.title")}
              text={t("datalist.none.text")}
              primary={{ label: t("datalist.none.reset"), onClick: () => set({ filters: {} }) }}
            />
          ) : state.mode === "table" ? (
            <TableTemplate
              caption={p.label}
              columns={columns}
              rows={pageRecords.map((r) => ({
                id: r.id,
                label: r.label,
                cells: r.cells,
                actions: r.actions,
              }))}
              sort={state.sort ?? undefined}
              onSort={pick}
            />
          ) : (
            <ul className="ws-datalist__cards">
              {pageRecords.map((r) => (
                <li key={r.id}>
                  <ListRowTemplate {...r.card} actions={r.actions} />
                </li>
              ))}
            </ul>
          )}
          {shown.length > 0 ? (
            <Pagination
              page={at}
              pageSize={pageSize}
              recordCount={shown.length}
              onChange={(next) => {
                setPageSize(next.pageSize);
                setPage(next.page);
              }}
              firstRow={() =>
                listRef.current?.querySelector<HTMLElement>("a[href], tr[tabindex], button") ?? null
              }
            />
          ) : null}
        </>
      )}
    </section>
  );
}
