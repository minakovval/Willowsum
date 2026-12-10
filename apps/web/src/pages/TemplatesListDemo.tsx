import { useState } from "react";
import { useT, type MessageKey } from "@willowsum/i18n";
import {
  Field,
  FilterBar,
  FilterChecks,
  FilterDateRange,
  FilterGroup,
  FilterRow,
  Icon,
  ListPanelTemplate,
  ListRowTemplate,
  PageLayoutGrid,
  PageLayoutSkeleton,
  TableTemplate,
  type FilterChipItem,
  type MenuItem,
  type PageLayoutDescription,
  type TableColumn,
} from "@willowsum/ui";

const TODAY = "2026-12-10";
const noop = () => undefined;

/** The layout one page description gives to both the page and its skeleton (DS-24@PoC v2 FR 6). */
const LAYOUT: PageLayoutDescription = {
  columns: 12,
  areas: [
    { id: "calendar", column: "1 / span 7", row: "1 / span 2", shape: { kind: "calendar", weeks: 4 } },
    { id: "cardA", column: "8 / span 5", row: "1", shape: { kind: "text", lines: 3 } },
    { id: "cardB", column: "8 / span 5", row: "2", shape: { kind: "list", rows: 2 } },
    { id: "table", column: "1 / span 12", row: "3", shape: { kind: "table", rows: 3, columns: 4 } },
  ],
};

/** DS-24@PoC v2 (R2): the table, list-row, list-panel templates and the layout skeleton in every state, synthetic values. */
export function TemplatesListDemo() {
  const t = useT();
  const k = (key: string) => t(`gallery.r2.${key}` as MessageKey);
  const menu: MenuItem[] = [
    { id: "edit", label: k("menu.edit"), icon: "edit" },
    { id: "delete", label: k("menu.delete"), icon: "trash", danger: true },
  ];
  const columns: TableColumn[] = [
    { key: "who", label: k("col.who"), width: "30%", sortable: true, sortTitle: k("col.whoSort") },
    { key: "category", label: k("col.category"), width: "22%" },
    { key: "date", label: k("col.date"), width: "20%", sortable: true, sortTitle: k("col.dateSort") },
    { key: "sum", label: k("col.sum"), type: "amount", width: "18%" },
  ];
  const rows = [
    { id: "r1", who: k("row.who1"), category: k("row.cat1"), date: k("row.date1"), sum: "−250,50 ₴" },
    { id: "r2", who: k("row.who2"), category: k("row.cat2"), date: k("row.date2"), sum: "−1 320,00 ₴" },
    { id: "r3", who: k("row.whoLong"), category: k("row.cat3"), date: k("row.date3"), sum: "+18 000,00 ₴" },
  ].map((r) => ({
    id: r.id,
    label: r.who,
    cells: { who: r.who, category: r.category, date: r.date, sum: r.sum },
    actions: r.id === "r2" ? undefined : menu,
    edit: r.id === "r1" ? { label: k("row.editSum"), onClick: noop } : undefined,
  }));
  const [sort, setSort] = useState<{ key: string; direction: "asc" | "desc" }>({
    key: "date",
    direction: "desc",
  });
  const common = {
    columns,
    sort,
    onSort: (key: string) =>
      setSort((s) => ({ key, direction: s.key === key && s.direction === "desc" ? "asc" : "desc" })),
  };

  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState<{ accounts: string[]; type: string[] }>({
    accounts: ["a1", "a2"],
    type: ["out"],
  });
  const [draft, setDraft] = useState(applied);
  const [range, setRange] = useState({ from: "2026-10-01", to: "2026-12-31" });
  const accounts = [
    { value: "a1", label: k("filter.acc1") },
    { value: "a2", label: k("filter.acc2") },
    { value: "a3", label: k("filter.acc3") },
  ];
  const types = [
    { value: "out", label: k("filter.out") },
    { value: "in", label: k("filter.in") },
  ];
  const names = (list: readonly { value: string; label: string }[], ids: readonly string[]) =>
    list
      .filter((o) => ids.includes(o.value))
      .map((o) => o.label)
      .join(", ");
  const chips: FilterChipItem[] = [];
  if (applied.accounts.length)
    chips.push({
      id: "accounts",
      field: k("filter.accounts"),
      value: names(accounts, applied.accounts),
      text: `${k("filter.accounts")}: ${names(accounts, applied.accounts)}`,
    });
  if (applied.type.length)
    chips.push({
      id: "type",
      field: k("filter.type"),
      value: names(types, applied.type),
      text: `${k("filter.type")}: ${names(types, applied.type)}`,
    });
  const bar = (
    <FilterBar
      count={chips.length}
      chips={chips}
      onOpen={() => setDraft(applied)}
      onRemove={(id) => setApplied((a) => ({ ...a, [id]: [] }))}
      onApply={() => setApplied(draft)}
      onReset={() => setApplied({ accounts: [], type: [] })}
    >
      <FilterRow label={k("filter.period")} summary={`${range.from} – ${range.to}`} popup="dialog">
        <FilterDateRange
          fromLabel={k("filter.from")}
          toLabel={k("filter.to")}
          from={range.from}
          to={range.to}
          today={TODAY}
          onChange={setRange}
        />
      </FilterRow>
      <FilterRow
        label={k("filter.accounts")}
        summary={draft.accounts.length ? names(accounts, draft.accounts) : k("filter.all")}
        unset={draft.accounts.length === 0}
      >
        <FilterChecks
          label={k("filter.accounts")}
          options={accounts}
          value={draft.accounts}
          onChange={(v) => setDraft((d) => ({ ...d, accounts: v }))}
        />
      </FilterRow>
      <FilterGroup label={k("filter.type")}>
        <FilterChecks
          label={k("filter.type")}
          options={types}
          value={draft.type}
          onChange={(v) => setDraft((d) => ({ ...d, type: v }))}
        />
      </FilterGroup>
    </FilterBar>
  );
  const search = (
    <Field
      label={k("panel.search")}
      labelHidden
      type="search"
      size="search"
      value={query}
      onChange={setQuery}
      placeholder={k("panel.search")}
      prefix={<Icon name="search" size={16} />}
    />
  );

  const slots = {
    calendar: <p className="ws-card">{k("layout.calendar")}</p>,
    cardA: <p className="ws-card">{k("layout.cardA")}</p>,
    cardB: <p className="ws-card">{k("layout.cardB")}</p>,
    table: <p className="ws-card">{k("layout.table")}</p>,
  };

  return (
    <>
      <figure data-case="table-template">
        <figcaption className="ws-text-label ws-muted">{k("table")}</figcaption>
        <TableTemplate
          {...common}
          caption={k("table.caption")}
          rows={rows}
          summary={{ count: 128, total: "1 284 560,00 €" }}
          footer={undefined}
        />
      </figure>
      <figure data-case="table-template-states">
        <figcaption className="ws-text-label ws-muted">{k("table.states")}</figcaption>
        <TableTemplate {...common} caption={k("table.caption")} rows={[]} state="loading" />
        <TableTemplate {...common} caption={k("table.caption")} rows={[]} state="empty" />
        <TableTemplate
          {...common}
          caption={k("table.caption")}
          rows={[]}
          state="error"
          error={{ onRetry: noop, code: "ERR-2417" }}
        />
      </figure>

      <figure data-case="list-row-template">
        <figcaption className="ws-text-label ws-muted">{k("row")}</figcaption>
        <ListRowTemplate
          title={k("row.who1")}
          meta={k("row.meta")}
          amount={{ value: "-250.50", currency: "UAH" }}
          badge={{ label: k("row.badge"), tone: "info" }}
          href="#/gallery/tokens"
          actions={menu}
        />
        <ListRowTemplate
          title={k("row.whoLong")}
          meta={k("row.metaLong")}
          amount={{ value: "-1320.00", currency: "UAH" }}
          onOpen={noop}
          actions={menu}
          selected
          onSelectedChange={noop}
        />
        <ListRowTemplate title={k("row.who2")} meta={k("row.meta")} archived onOpen={noop} />
        <ListRowTemplate title="" loading />
      </figure>

      <figure data-case="list-panel-template">
        <figcaption className="ws-text-label ws-muted">{k("panel")}</figcaption>
        <ListPanelTemplate
          label={k("panel.label")}
          search={search}
          filters={bar}
          summary={k("panel.summary")}
          status={query ? k("panel.found") : undefined}
        />
        <figcaption className="ws-text-label ws-muted">{k("panel.plain")}</figcaption>
        <ListPanelTemplate
          label={k("panel.label")}
          search={search}
          filters={
            <FilterBar count={0} chips={[]} onRemove={noop} onApply={noop} onReset={noop}>
              <FilterGroup label={k("filter.type")}>
                <FilterChecks label={k("filter.type")} options={types} value={[]} onChange={noop} />
              </FilterGroup>
            </FilterBar>
          }
          summary={k("panel.summary")}
        />
      </figure>

      <figure data-case="layout-skeleton">
        <figcaption className="ws-text-label ws-muted">{k("layout")}</figcaption>
        <PageLayoutSkeleton layout={LAYOUT} slow />
        <figcaption className="ws-text-label ws-muted">{k("layout.loaded")}</figcaption>
        <PageLayoutGrid layout={LAYOUT} slots={slots} />
      </figure>
    </>
  );
}
