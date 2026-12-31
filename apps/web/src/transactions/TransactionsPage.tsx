import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatLocaleOf,
  formatMoney,
  useI18n,
  useT,
  type Locale,
  type MessageKey,
  type Translate,
} from "@willowsum/i18n";
import {
  Banner,
  Button,
  Field,
  Icon,
  ListPanelTemplate,
  MenuButton,
  PageHeaderTemplate,
  Pagination,
  SelectionBar,
  Table,
  useRestoredListState,
  useTransactionTableColumns,
  type MenuItem,
  type PageTab,
  type TransactionColumn,
  ErrorState,
  EmptyState,
} from "@willowsum/ui";
import { ListParams } from "./ListParams.tsx";
import { TransactionsSkeleton } from "./TransactionsSkeleton.tsx";
import { useSavedSort, useSortKey } from "./sortStore.ts";
import { AppLayout } from "../pages/AppLayout.tsx";
import { UnbuiltState } from "../pages/SectionPage.tsx";
import { RulesPanel } from "../rules/RulesPage.tsx";
import {
  childPath,
  IMPORT_WIZARD_PATH,
  TRANSACTIONS,
  transactionIdOf,
  transactionPath,
} from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import {
  DEFAULT_SORT,
  DEFAULT_VIEW,
  isListView,
  listFilter,
  nextSort,
  SEARCH_MAX_LENGTH,
  SORTABLE,
  useFilterChoices,
  useTabCounts,
  useTransactionsPage,
  type ListRow,
  type ListSummary,
  type ListView,
  type SummaryTotal,
} from "./list.ts";
import { activeCount, filtersFromHash } from "./filters.ts";
import { NewTransactionDialog } from "./NewTransactionDialog.tsx";
import { DraftBanner } from "../import/DraftBanner.tsx";
import type { DraftGone } from "../import/CancelDraft.tsx";
import { RemainingBanner } from "../import/RemainingBanner.tsx";
import { useImportDraft, type Draft } from "../import/draft.ts";
import { useRestoredCount } from "./deleted.ts";
import { DoubtfulPairs } from "./DoubtfulPairs.tsx";
import { PairsPanel } from "./PairsPanel.tsx";
import { TransactionDetailPanel } from "./TransactionDetailPanel.tsx";
import { ReviewQueue } from "./ReviewQueue.tsx";
import { transactionTableRow } from "./TransactionTableRow.tsx";
import { shownName } from "./shown.ts";
import { TransactionFilters } from "./TransactionFilters.tsx";
import { BulkBanner } from "./BulkBanner.tsx";
import { BulkDialog } from "./BulkDialog.tsx";
import { refreshReviewCount } from "./reviewCount.ts";
import { useAuthApi } from "../auth/api.ts";
import {
  selectionBody,
  useBulkProgress,
  useSelectionSum,
  type BulkAction,
  type BulkReport,
  type Selection,
} from "./bulk.ts";
import { replaceRoute } from "../routing/origin.ts";
import "./transactions.css";
import "./transactionDetail.css";

export type TransactionsTab = "list" | "review" | "pairs" | "rules";

/** How long the search waits after the last key before it asks the server. */
const SEARCH_DELAY_MS = 300;
const FORMS = ["one", "few", "many", "other"] as const;

/** A counted phrase in the interface language: «1 транзакція за найближчим курсом», «без 2 записів: немає курсу». */
function counted(t: Translate, locale: Locale, base: string, count: number): string {
  const rule = new Intl.PluralRules(formatLocaleOf(locale)).select(count);
  const form = (FORMS as readonly string[]).includes(rule) ? rule : "other";
  return t(`${base}.${form}` as MessageKey, { count });
}

/**
 * S-046 «Гроші → Транзакції» (FIN-03@PoC FR 13, FR 21, FR 25; DAT-01@PoC; canvas PocMoneyTx, PocMoneyTxEmpty,
 * PocMoneyTxLoading, PocMoneyTxError, PocMoneyTxNoResults, «Тексти» PocMoneyTxTexts): the header with «Імпортувати
 * виписку», «Історія імпорту» and «Нова транзакція»; the tabs «Транзакції» · «До розбору · N» · «Пари · N»; the list
 * toolbar, the totals, the table and the pagination. `newTransaction` — `/money/transactions/new`: the form is open.
 */
export function TransactionsPage({
  tab = "list",
  newTransaction = false,
}: {
  tab?: TransactionsTab;
  newTransaction?: boolean;
}) {
  const t = useT();
  const title = t(TRANSACTIONS.label);
  useDocumentTitle(tab === "rules" ? t("rules.title") : title);
  const [adding, setAdding] = useState(newTransaction);
  const [added, setCreated] = useState(0);
  // What the list shows is read again after a new transaction and after «Відмінити» of a delete (DS-03@PoC AC10).
  const created = added + useRestoredCount();
  const counts = useTabCounts();
  // IMP-08@main-flows FR 1, AC21: with no transactions the two actions are in the middle of the page, the header has none.
  const [listEmpty, setListEmpty] = useState(false);
  // The same on «Правила»: with no rules and no transactions the empty state holds the upload entry.
  const [rulesOfferUpload, setRulesOfferUpload] = useState(false);
  const { state: draftState, retry: reloadDraft } = useImportDraft();
  const draft = draftState.kind === "ready" ? draftState.draft : null;
  // IMP-01@main-flows FR 7: how the draft left the page; focus then goes to the entry, which is active again.
  const [draftGone, setDraftGone] = useState<DraftGone | null>(null);
  const focusEntry = useRef(false);
  const onDraftGone = (how: DraftGone) => {
    setDraftGone(how);
    focusEntry.current = true;
    // Applied elsewhere: the list and the banners of this page are out of date.
    if (how === "applied") setCreated((n) => n + 1);
    reloadDraft();
  };
  useEffect(() => {
    if (!focusEntry.current || draft) return;
    focusEntry.current = false;
    document.querySelector<HTMLElement>(`main a[href="${hrefFor(IMPORT_WIZARD_PATH)}"]`)?.focus();
  }, [draft]);
  // IMP-03@PoC AC17: the number of «Пари · N» follows the actions of the tab.
  const [pairsLive, setPairsLive] = useState<number | null>(null);
  const pairs = pairsLive ?? counts.pairs;
  const close = () => {
    setAdding(false);
    if (newTransaction) replaceRoute(hrefFor(TRANSACTIONS.path));
  };
  // FR 25, AC16: an empty queue shows the name only; «Пари · N» the same way.
  const tabs: PageTab[] = [
    { id: "list", label: t("tx.tab.list"), href: hrefFor(TRANSACTIONS.path) },
    {
      id: "review",
      label: counts.review ? t("tx.tab.reviewCount", { count: counts.review }) : t("tx.tab.review"),
      href: hrefFor(childPath("review")),
    },
    {
      id: "pairs",
      label: pairs ? t("tx.tab.pairsCount", { count: pairs }) : t("tx.tab.pairs"),
      href: hrefFor(childPath("pairs")),
    },
    { id: "rules", label: t("tx.tab.rules"), href: hrefFor(childPath("rules")) },
  ];
  // UX-09 № 32, CMP-61 AC11: two extra actions, so both are icon buttons after «Нова транзакція».
  const more: MenuItem[] = [
    {
      id: "history",
      label: t("action.importHistory"),
      icon: "documents",
      href: hrefFor(childPath("importHistory")),
    },
    {
      id: "templates",
      label: t("action.importTemplates"),
      icon: "list",
      href: hrefFor(childPath("importTemplates")),
    },
  ];
  return (
    <AppLayout sectionId="money" pageId={TRANSACTIONS.id}>
      <PageHeaderTemplate
        title={title}
        actions={
          // Board «Незавершений імпорт»: the inactive entry stays in the header while the list is empty and a draft exists.
          tab === "list" && listEmpty && !draft ? undefined : (
            <>
              {draft ? (
                // IMP-08@main-flows FR 2: while a draft exists the entry is inactive, with the hint about the unfinished import.
                <Button
                  icon="upload"
                  label={t("action.importStatement")}
                  disabled
                  disabledReason={t("import.draft.disabled")}
                  // The draft banner below already says it (IMP-08 FR 2 asks for the hint on the entry).
                  reasonInTooltip
                />
              ) : tab === "rules" && rulesOfferUpload ? null : (
                <Button
                  icon="upload"
                  label={t("action.importStatement")}
                  href={hrefFor(IMPORT_WIZARD_PATH)}
                />
              )}
              <Button
                variant="tonal"
                // eslint-disable-next-line no-restricted-syntax -- «plus» is the icon name, not a plan
                icon="plus"
                label={t("newTx.title")}
                onClick={() => setAdding(true)}
              />
            </>
          )
        }
        more={more}
        moreLook="icon"
        tabs={{ label: t("tx.tabs"), items: tabs, selected: tab, panelId: "tx-panel" }}
      >
        {draftGone === "applied" || draftGone === "missing" ? (
          <Banner
            tone="info"
            title={t(`import.draft.${draftGone}.title`)}
            text={t(`import.draft.${draftGone}.text`)}
            closeLabel={t("shell.close")}
            onDismiss={() => setDraftGone(null)}
          />
        ) : null}
        {draft ? <DraftBanner draft={draft} onGone={onDraftGone} /> : null}
        <RemainingBanner key={`remaining-${created}`} />
        {tab === "list" ? (
          <TransactionsList
            key={created}
            onAdd={() => setAdding(true)}
            onEmpty={setListEmpty}
            draft={draft}
          />
        ) : tab === "review" ? (
          <>
            <DoubtfulPairs />
            <ReviewQueue />
          </>
        ) : tab === "pairs" ? (
          <PairsPanel onCount={setPairsLive} />
        ) : (
          <RulesPanel onUploadOffered={setRulesOfferUpload} />
        )}
      </PageHeaderTemplate>
      <NewTransactionDialog open={adding} onClose={close} onCreated={() => setCreated((n) => n + 1)} />
    </AppLayout>
  );
}

function TransactionsList({
  onAdd,
  onEmpty,
  draft,
}: {
  onAdd: () => void;
  onEmpty: (empty: boolean) => void;
  draft: Draft | null;
}) {
  const { t, locale } = useI18n();
  // DAT-01@PoC FR 7, AC1: page, size, sort and search come back with the list; the scroll position once the rows are.
  const [shown, setShown] = useState(false);
  const [view, setView] = useRestoredListState<ListView>("transactions", DEFAULT_VIEW, {
    ready: shown,
    valid: isListView,
  });
  const { state, refreshing, retry, refresh } = useTransactionsPage(view);
  if (state.kind === "ready" && !shown) setShown(true);
  const ready0 = state.kind === "ready" ? state.data : null;
  const isEmpty =
    ready0 !== null &&
    ready0.count === 0 &&
    view.search === "" &&
    activeCount(view.filters) === 0 &&
    !refreshing;
  useEffect(() => {
    onEmpty(isEmpty);
    return () => onEmpty(false);
  }, [isEmpty, onEmpty]);

  // DAT-03@PoC FR 1: the selection; it is cleared when the conditions of the list change (search, filters, sort) —
  // not on another page — and after an action ran.
  const conditions = JSON.stringify([view.search, view.filters, view.sort]);
  const [picked, setPicked] = useState<{ key: string; value: Selection | null }>({
    key: conditions,
    value: null,
  });
  const selection = picked.key === conditions ? picked.value : null;
  const select = (value: Selection | null) => setPicked({ key: conditions, value });
  const headCheck = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<BulkAction | null>(null);
  const api = useAuthApi();
  // A bulk action or its «Відмінити» changes what waits for review: the list and «До розбору · N» are read again.
  const onFinished = useCallback(() => {
    refresh();
    void refreshReviewCount(api);
  }, [refresh, api]);
  const progress = useBulkProgress(onFinished);
  const sum = useSelectionSum(selection, ready0?.summary ?? null, t, locale);
  const [query, setQuery] = useState(view.search);
  const listRef = useRef<HTMLElement>(null);
  // DS-01@PoC AC20: the row opened as a side panel; closing it puts the focus back on that row.
  const [openId, setOpenId] = useState<string | null>(null);
  const closePanel = () => {
    const id = openId;
    setOpenId(null);
    refresh();
    if (id)
      window.setTimeout(
        () =>
          listRef.current?.querySelector<HTMLElement>(`a[href="${hrefFor(transactionPath(id))}"]`)?.focus(),
        0,
      );
  };
  const choices = useFilterChoices();
  // DAT-01@PoC FR 1: the list is drawn by the shared CMP-26 Table, with CMP-28's columns and cells.
  // CMP-62@PoC AC1, AC3: a pick sorts, is announced and is saved for this user; the saved sort comes back with the list.
  const [announced, setAnnounced] = useState("");
  const sortKey = useSortKey("transactions");
  const saveUserSort = useSavedSort(sortKey, view.sort, DEFAULT_SORT, (sort) =>
    setView((v) => ({ ...v, sort, page: 1 })),
  );
  const pickSort = (column: TransactionColumn) => {
    const sort = nextSort(view.sort, column);
    setView((v) => ({ ...v, sort, page: 1 }));
    saveUserSort(sort);
    setAnnounced(
      t("tx.sort.announce", {
        // only these three columns are sortable (SORTABLE), each has a text
        field: t(`tx.sort.field.${column as "merchant" | "when" | "amount"}`),
        direction: t(`tx.sort.dir.${sort.direction}`),
      }),
    );
  };
  const columns = useTransactionTableColumns({
    withAsset: false,
    sortable: SORTABLE,
    compact: openId !== null,
  });

  // FIN-03@PoC FR 34: a link with `?account=` or `?merchant=` opens the list with that one filter, from page 1 (set
  // while rendering, so no request goes out for the stored view first); the query is then dropped from the address
  // so that «назад» and a reload come back to the list as the user left it.
  const [linked, setLinked] = useState(() => filtersFromHash(window.location.hash));
  if (linked) {
    setLinked(null);
    setQuery("");
    setView((v) => ({ ...v, page: 1, search: "", filters: linked }));
  }
  useEffect(() => {
    if (filtersFromHash(window.location.hash))
      window.history.replaceState(window.history.state, "", hrefFor(TRANSACTIONS.path));
  }, []);

  // The search asks the server once typing stops, from the first page (DAT-01@PoC FR 5).
  useEffect(() => {
    // A text over the limit is not sent: the field says it is too long (CMP-02@ds FR 15).
    if (query === view.search || query.length > SEARCH_MAX_LENGTH) return;
    const timer = window.setTimeout(
      () => setView((v) => ({ ...v, search: query, page: 1 })),
      SEARCH_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [query, view.search, setView]);

  if (state.kind === "off") return <UnbuiltState icon={TRANSACTIONS.icon} />;
  if (state.kind === "error")
    return <ListError supportId={state.supportId} tooMany={state.tooMany === true} retry={retry} />;
  const ready = state.kind === "ready" ? state.data : null;
  const filtered = activeCount(view.filters) > 0;
  // FIN-03@PoC AC19: a space without transactions shows the empty state, without the toolbar.
  if (ready && ready.count === 0 && view.search === "" && !filtered && !refreshing)
    return <ListEmpty onAdd={onAdd} draft={draft !== null} />;

  // DAT-03@PoC FR 1, CMP-73: ticked rows, or «усі за фільтром» less the rows unticked by hand.
  const isSelected = (id: string) =>
    selection === null
      ? false
      : selection.kind === "ids"
        ? selection.ids.has(id)
        : !selection.excluded.has(id);
  const count =
    selection === null
      ? 0
      : selection.kind === "ids"
        ? selection.ids.size
        : Math.max(0, (ready?.count ?? 0) - selection.excluded.size);
  const pageChecked = !!ready && ready.rows.length > 0 && ready.rows.every((r) => isSelected(r.item.id));
  const tick = (rows: readonly ListRow[], on: boolean) => {
    if (selection?.kind === "filter") {
      const excluded = new Set(selection.excluded);
      for (const r of rows) {
        if (on) excluded.delete(r.item.id);
        else excluded.add(r.item.id);
      }
      select((ready?.count ?? 0) - excluded.size > 0 ? { kind: "filter", excluded } : null);
      return;
    }
    const ids = new Map(selection?.ids ?? []);
    for (const r of rows) {
      if (on) ids.set(r.item.id, nameOf(r));
      else ids.delete(r.item.id);
    }
    select(ids.size > 0 ? { kind: "ids", ids } : null);
  };
  const names = new Map([
    ...(ready?.rows.map((r) => [r.item.id, nameOf(r)] as const) ?? []),
    ...(selection?.kind === "ids" ? selection.ids : []),
  ]);

  // CMP-60@PoC «Стани», GRID-02@PoC FR 11: «Параметри» has one item, «Показати оригінальні валюти», which needs a
  // converted amount per row from the server; until the list returns one, the item and so the button are not shown.
  const paramsItems: readonly MenuItem[] = [];
  // GRID-02@PoC FR 9, AC7: when a narrow container shows the rows as cards the header is gone, so the toolbar has a
  // sort button with the same options; CSS shows it (the card form's container query), never JS.
  const sortItems = SORTABLE.map((column) => ({
    id: column,
    label: t(`transactionRow.sortBy.${column as Exclude<TransactionColumn, "type">}`),
    icon: "sort" as const,
    checked: view.sort.column === column,
    onSelect: () => pickSort(column),
  }));
  const sortChanged =
    view.sort.column !== DEFAULT_SORT.column || view.sort.direction !== DEFAULT_SORT.direction;
  const corrected = ready?.corrected ?? null;
  const resetSearch = () => {
    setQuery("");
    setView((v) => ({ ...v, search: "", page: 1 }));
    // The button leaves with its line; the focus goes to the field it emptied.
    listRef.current?.querySelector<HTMLElement>('input[type="search"]')?.focus();
  };
  const toolbar = (
    <ListPanelTemplate
      label={t("tx.toolbar")}
      end={
        <>
          <ListParams items={paramsItems} />
          <span className="tx-sort">
            <MenuButton
              menuLabel={t("tx.sort")}
              ariaLabel={t("tx.sort")}
              title={t("tx.sort")}
              placement="down"
              align="end"
              className="ws-icon-button"
              items={sortItems}
            >
              <Icon name="sort" size={16} />
              {sortChanged ? (
                <span className="tx-sort-dot" data-testid="sort-dot" aria-hidden="true" />
              ) : null}
            </MenuButton>
            <span className="ws-visually-hidden" data-testid="sort-announcement" aria-live="polite">
              {announced}
            </span>
          </span>
        </>
      }
      status={
        ready && (view.search !== "" || filtered) ? counted(t, locale, "tx.found", ready.count) : undefined
      }
      search={
        <Field
          label={t("tx.search.label")}
          labelHidden
          type="search"
          size="search"
          value={query}
          onChange={setQuery}
          placeholder={t("tx.search.placeholder")}
          maxLength={SEARCH_MAX_LENGTH}
          prefix={<Icon name="search" size={16} />}
        />
      }
      filters={
        <TransactionFilters
          filters={view.filters}
          onChange={(filters) => setView((v) => ({ ...v, filters, page: 1 }))}
          accounts={choices.accounts}
          tags={choices.tags}
          categories={choices.categories}
          names={choices.names}
        />
      }
    />
  );

  return (
    <div className="tx-split" data-panel={openId ?? undefined}>
      <section
        className="tx-list"
        aria-busy={refreshing || undefined}
        ref={listRef}
        onClick={(e) => {
          // A plain click on a row opens the panel; a click with a modifier or a middle click keeps the link's own way.
          if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
            return;
          const link = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
          const id = link ? transactionIdOf(link.getAttribute("href")!.replace(/^#/, "")) : null;
          if (!link || !id) return;
          e.preventDefault();
          setOpenId(id);
        }}
      >
        {toolbar}
        {!ready ? (
          <TransactionsSkeleton rows={view.pageSize} />
        ) : ready.count === 0 ? (
          <NoResults query={view.search.trim()} filtered={filtered} onReset={resetSearch} />
        ) : (
          <>
            {corrected === null ? null : (
              <div className="tx-corrected" role="status">
                <span>{t("tx.corrected.text", { query: view.search.trim(), corrected })}</span>
                <Button variant="quiet" size="sm" label={t("tx.corrected.reset")} onClick={resetSearch} />
              </div>
            )}
            <Totals summary={ready.summary} />
            {progress.tracked ? (
              <BulkBanner
                tracked={progress.tracked}
                failed={progress.failed}
                reload={progress.reload}
                now={Date.now}
                onChanged={onFinished}
              />
            ) : null}
            {count > 0 ? (
              <SelectionBar
                count={count}
                sum={sum}
                filterCount={ready.count}
                allSelected={selection?.kind === "filter"}
                excluded={selection?.kind === "filter" ? selection.excluded.size : 0}
                busy={progress.tracked?.report?.status === "running"}
                actions={(["setCategory", "addTags", "confirmCategory"] as const).map((a) => ({
                  id: a,
                  label: t(`bulk.action.${a}`),
                  icon: a === "confirmCategory" ? "check" : "tag",
                  onSelect: () => setDialog(a),
                }))}
                onSelectAll={pageChecked ? () => select({ kind: "filter", excluded: new Set() }) : undefined}
                onSelectPage={() =>
                  select({ kind: "ids", ids: new Map(ready.rows.map((r) => [r.item.id, nameOf(r)])) })
                }
                onClear={() => {
                  select(null);
                  headCheck.current?.focus();
                }}
              />
            ) : null}
            <Table
              caption={t(TRANSACTIONS.label)}
              className="tx-table ws-sticky-head"
              columns={columns}
              rows={ready.rows.map((row) => transactionTableRow(t, locale, row, openId !== null))}
              sort={{ key: view.sort.column, direction: view.sort.direction }}
              // the page announces every sort, from a heading or the menu, in its own live region
              announceSort={false}
              onSort={(key) => pickSort(key as TransactionColumn)}
              selection={{
                selected: new Set(ready.rows.filter((r) => isSelected(r.item.id)).map((r) => r.item.id)),
                onChange: (id, on) =>
                  tick(
                    ready.rows.filter((r) => r.item.id === id),
                    on,
                  ),
                page: {
                  checked: pageChecked,
                  label: t("bulk.selectPage"),
                  onChange: (on) => tick(ready.rows, on),
                },
              }}
              selectPageRef={headCheck}
            />
            <BulkDialog
              key={dialog ?? ""}
              action={dialog}
              count={count}
              selection={selectionBody(
                selection ?? { kind: "ids", ids: new Map() },
                // «Усі за фільтром» means the rows on screen: the corrected query when it is the one shown.
                listFilter({ ...view, search: corrected ?? view.search }),
              )}
              names={names}
              onClose={() => setDialog(null)}
              onStarted={(report: BulkReport) => {
                setDialog(null);
                select(null);
                if (report.status !== "running") onFinished();
              }}
            />
            <Pagination
              className="tx-pagination"
              page={view.page}
              pageSize={view.pageSize}
              recordCount={ready.count}
              loading={refreshing}
              onChange={(next) => setView((v) => ({ ...v, ...next }))}
              firstRow={() => listRef.current?.querySelector<HTMLElement>(".ws-dtable .ws-row-open") ?? null}
            />
          </>
        )}
      </section>
      {openId ? (
        <TransactionDetailPanel transactionId={openId} onClose={closePanel} onChanged={refresh} />
      ) : null}
    </div>
  );
}

/** The row's name as the list shows it, for the examples of «Що станеться». */
const nameOf = (row: ListRow) => shownName(row.item, "—");

/**
 * The totals above the table (FIN-03@PoC FR 13, DAT-01@PoC FR 12): «Надходження», «Списання» and «Різниця» in the
 * profile currency at the official rate of each transaction's date; «приблизно» and the count of nearest-rate
 * transactions, or «без N записів: немає курсу» with the partial total; no total at all when no record has a rate.
 */
function Totals({ summary }: { summary: ListSummary }) {
  const { t, locale } = useI18n();
  const parts: { key: string; label: MessageKey; total: SummaryTotal }[] = [
    { key: "income", label: "tx.summary.income", total: summary.income },
    { key: "expense", label: "tx.summary.expense", total: summary.expense },
    { key: "difference", label: "tx.summary.difference", total: summary.difference },
  ];
  const marks: string[] = [];
  const all = summary.difference;
  if (all.approximate) marks.push(t("tx.summary.approximate"));
  if (all.nearestRateCount > 0) marks.push(counted(t, locale, "tx.summary.nearest", all.nearestRateCount));
  if (all.noRateCount > 0) marks.push(counted(t, locale, "tx.summary.noRate", all.noRateCount));
  return (
    <div className="tx-totals" role="group" aria-label={t("tx.summary.label")}>
      {parts.map((p) => (
        <span key={p.key} className="tx-total">
          <span className="ws-muted">{t(p.label)}</span>{" "}
          <span className="ws-tabular tx-total-amount">
            {p.total.total
              ? formatMoney(locale, p.total.total.amount, p.total.total.currency, { signed: true })
              : "—"}
          </span>
        </span>
      ))}
      {all.converted ? (
        <span className="ws-muted">{t("tx.summary.converted", { currency: summary.currency })}</span>
      ) : null}
      {marks.length > 0 ? <span className="tx-total-marks">{marks.join(" · ")}</span> : null}
    </div>
  );
}

/**
 * FIN-03@PoC FR 21: the last button of the header row, «…» → «Історія імпорту» and (BUD-14@PoC FR 4) «Правила категорій»
 * (S-197; the item shows the number of rules, and is not offered while the function is switched off for the space).
 */
/** FIN-03@PoC AC19: «Транзакцій ще немає» with «Імпортувати виписку» and «Додати вручну». */
function ListEmpty({ onAdd, draft }: { onAdd: () => void; draft: boolean }) {
  const t = useT();
  return (
    <div className="ws-card tx-state">
      <EmptyState
        icon="transactions"
        title={t("tx.empty.title")}
        text={t(draft ? "tx.empty.draftBody" : "tx.empty.body")}
        // One primary action per screen (CMP-01 AC1): «Додати дані з файлів», then «Додати вручну».
        {...(draft
          ? {}
          : {
              primary: {
                label: t("action.importStatement"),
                icon: "upload",
                href: hrefFor(IMPORT_WIZARD_PATH),
              },
              secondary: { label: t("tx.empty.add"), onClick: onAdd },
              note: t("tx.empty.formats"),
            })}
      />
    </div>
  );
}

/**
 * «Нічого не знайдено» (DS-03@PoC AC6). After a search: the advice names what narrows the list and the one action
 * clears the search. Filters alone: the advice to change them, no action (they are cleared in the toolbar chips).
 */
function NoResults({ query, filtered, onReset }: { query: string; filtered: boolean; onReset: () => void }) {
  const t = useT();
  return (
    <section className="ws-card tx-state" aria-labelledby="tx-none-title">
      <Icon name="search" size={40} tone="muted" />
      <h2 id="tx-none-title" className="ws-text-heading-3">
        {t("tx.noResults.title")}
      </h2>
      <p className="ws-muted">
        {query
          ? t(filtered ? "tx.noResults.searchFiltered" : "tx.noResults.search", { query })
          : t("tx.noResults.filters")}
      </p>
      {query ? <Button label={t("tx.corrected.reset")} onClick={onReset} /> : null}
    </section>
  );
}

/** The list did not load (canvas PocMoneyTxError, CMP-24); «tooMany» asks for a filter, a retry would not help. */
function ListError({
  supportId,
  tooMany,
  retry,
}: {
  supportId: string | undefined;
  tooMany: boolean;
  retry: () => void;
}) {
  const t = useT();
  return (
    <section className="ws-card tx-state">
      <ErrorState
        placement="area"
        role="status"
        text={t(tooMany ? "tx.error.tooMany" : "tx.error.body")}
        code={supportId}
        onRetry={tooMany ? undefined : retry}
      />
    </section>
  );
}
