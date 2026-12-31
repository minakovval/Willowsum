import { useState, type ReactNode } from "react";
import { useT, type MessageKey } from "@willowsum/i18n";
import {
  Button,
  Field,
  FilterBar,
  FilterChecks,
  FilterGroup,
  FilterRow,
  Icon,
  ListPanelTemplate,
  SkeletonShapes,
  useRestoredListState,
  EmptyState,
} from "@willowsum/ui";
import { leave } from "../routing/origin.ts";
import { ACCOUNTS, childPath, IMPORT_WIZARD_PATH } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { AppLayout } from "../pages/AppLayout.tsx";
import { UnbuiltState } from "../pages/SectionPage.tsx";
import { WithSpaceToday } from "../space/today.tsx";
import { AddAccountDialog } from "./AddAccountDialog.tsx";
import { NewAccountDialog } from "./NewAccountDialog.tsx";
import { KINDS, type AccountKind } from "./newAccount.ts";
import { AccountGroup } from "./AccountGroup.tsx";
import { useAccounts, useAccountsSummary, useFavourite, type Account, type AccountsSummary } from "./api.ts";
import {
  FILTER_FIELDS,
  matches,
  NO_FILTERS,
  type AccountFilterField,
  type AccountFilters,
  type SortDirection,
} from "./filters.ts";
import { MoneyTogether, RateBanner, Sources } from "./Summary.tsx";
import "./accounts.css";

interface View {
  readonly showClosed: boolean;
  readonly filters: AccountFilters;
  readonly query: string;
  readonly sort: SortDirection | null;
}
const FIRST_VIEW: View = { showClosed: false, filters: NO_FILTERS, query: "", sort: null };

function isView(value: unknown): value is View {
  const v = value as Partial<View> | null;
  return (
    typeof v === "object" &&
    v !== null &&
    typeof v.showClosed === "boolean" &&
    typeof v.query === "string" &&
    (v.sort === null || v.sort === "asc" || v.sort === "desc") &&
    typeof v.filters === "object" &&
    v.filters !== null &&
    FILTER_FIELDS.every((f) => typeof v.filters![f] === "string")
  );
}

/**
 * S-050 «Рахунки» (FIN-01@PoC c), GRID-02@PoC FR 1; canvas PocMoneyAccounts, PocMoneyAccountsStale): the header with
 * «Імпортувати виписку» and «Додати рахунок» and no tabs, «Гроші разом» 8 + «Джерела даних» 4, the list toolbar,
 * then the groups «Готівкові» and «Кредитні» on the full 12 columns. No brokerage accounts in «Гроші».
 */
export function AccountsPage({ creating = false, today }: { creating?: boolean; today?: string }) {
  const t = useT();
  const title = t(ACCOUNTS.label);
  useDocumentTitle(title);
  const [adding, setAdding] = useState(false);
  // UX guide 11.5: back from an account card, the filters, the sort and the scroll position are as they were.
  const [loaded, setLoaded] = useState(false);
  const [view, setView] = useRestoredListState<View>("money-accounts", FIRST_VIEW, {
    ready: loaded,
    valid: isView,
  });
  const { showClosed, filters, query, sort } = view;
  const change = (next: Partial<View>) => setView((v) => ({ ...v, ...next }));
  const setShowClosed = (showClosed: boolean) => change({ showClosed });
  const setFilters = (filters: AccountFilters) => change({ filters });
  const setQuery = (query: string) => change({ query });
  const accounts = useAccounts(showClosed);
  const summary = useAccountsSummary();
  // The rows and the cards above them are on screen: the page is tall enough for the saved position.
  if (!loaded && accounts.state.kind === "ready" && summary.state.kind !== "loading") setLoaded(true);
  // Once a row was read the space has accounts: «Показати закриті» is switched off without a new check.
  const [seenAny, setSeenAny] = useState(false);
  if (!seenAny && accounts.state.kind === "ready" && accounts.state.data.length > 0) setSeenAny(true);
  const favourite = useFavourite(accounts.patch);
  const add = () => setAdding(true);
  const off = accounts.state.kind === "off";
  const none = accounts.state.kind === "ready" && !showClosed && accounts.state.data.length === 0;

  return (
    <AppLayout sectionId="money" pageId={ACCOUNTS.id}>
      <div className="accounts-head">
        <div>
          <h1>{title}</h1>
          <p className="ws-muted">{t("accounts.subtitle")}</p>
        </div>
        {/* CMP-01 AC1: with no accounts the two actions live in the empty state (one primary there), not in the header too. */}
        {none ? null : (
          <div className="accounts-head-actions">
            <Button label={t("action.importStatement")} icon="upload" href={hrefFor(IMPORT_WIZARD_PATH)} />
            <AddButton primary onClick={add} />
          </div>
        )}
      </div>
      {off ? (
        <UnbuiltState icon={ACCOUNTS.icon} />
      ) : accounts.state.kind === "loading" ? (
        <AccountsLoading />
      ) : accounts.state.kind === "error" ? (
        <AccountsError supportId={accounts.state.supportId} retry={accounts.retry} />
      ) : none ? (
        <NoActive
          seenAny={seenAny}
          onAdd={add}
          toolbar={
            <Toolbar
              showClosed={showClosed}
              onShowClosed={setShowClosed}
              filters={filters}
              onFilters={setFilters}
              query={query}
              onQuery={setQuery}
              accounts={[]}
            />
          }
        />
      ) : accounts.state.kind === "ready" ? (
        <div className="accounts-grid">
          {summary.state.kind === "ready" && summary.state.data.moneyTogether.staleRateCount > 0 ? (
            <RateBanner summary={summary.state.data} />
          ) : null}
          <MoneyTogether state={summary.state} retry={summary.retry} />
          <Sources state={summary.state} />
          <Toolbar
            showClosed={showClosed}
            onShowClosed={setShowClosed}
            filters={filters}
            onFilters={setFilters}
            query={query}
            onQuery={setQuery}
            accounts={accounts.state.data}
          />
          <Groups
            accounts={accounts.state.data}
            filters={filters}
            query={query}
            sort={sort}
            onSort={() => change({ sort: sort === "asc" ? "desc" : "asc" })}
            showClosed={showClosed}
            summary={summary.state.kind === "ready" ? summary.state.data : null}
            favourite={favourite}
          />
        </div>
      ) : null}
      <AddAccountDialog open={adding} onClose={() => setAdding(false)} />
      {creating ? (
        <WithSpaceToday today={today}>
          {(day) => (
            <NewAccountDialog
              open
              today={day}
              initialKind={kindFromHash(window.location.hash)}
              // UX guide 11.5: back to «Борги» or the page of «+ Додати» the form was opened from.
              onClose={() => leave(ACCOUNTS.path, ownForm)}
              onCreated={() => {
                // FIN-01@main-flows: a saved account always returns to the list; no budget creation follows.
                // The saved account is shown on the list, so only «Рахунки» itself is returned to.
                leave(ACCOUNTS.path, { ...ownForm, accept: (path) => path === ACCOUNTS.path });
                accounts.retry();
                summary.retry();
              }}
            />
          )}
        </WithSpaceToday>
      ) : null}
    </AppLayout>
  );
}

const ownForm = { own: (path: string) => path === childPath("newAccount") };

/** `#/money/accounts/new?type=loan` («Додати кредит» of «Борги») opens the form with that kind chosen. */
function kindFromHash(hash: string): AccountKind | undefined {
  const type = new URLSearchParams(hash.split("?")[1] ?? "").get("type");
  return KINDS.find((k) => k === type);
}

/**
 * The list toolbar (FIN-01@PoC FR 22, FR 23; FIN-12@PoC AC18; GRID-02@PoC FR 9, FR 10; CMP-60, CMP-32): «Фільтри · N»
 * with the chips of the active filters (rows «Тип», «Валюта», «Джерело») and the icon button «Параметри» (sliders)
 * with «Показати закриті». No «Колонки» and no «Змінити порядок»: the columns are fixed.
 */
function Toolbar({
  showClosed,
  onShowClosed,
  filters,
  onFilters,
  query,
  onQuery,
  accounts,
}: {
  showClosed: boolean;
  onShowClosed: (v: boolean) => void;
  filters: AccountFilters;
  onFilters: (f: AccountFilters) => void;
  query: string;
  onQuery: (q: string) => void;
  accounts: readonly Account[];
}) {
  const t = useT();
  const [draft, setDraft] = useState<AccountFilters>(filters);
  const label = (f: AccountFilterField) => t(ROW_LABEL[f]);
  const options = (f: AccountFilterField): { value: string; label: string }[] => {
    const values =
      f === "currency"
        ? [...new Set(accounts.flatMap((a) => a.currencies.map((c) => c.currency)))].sort()
        : f === "kind"
          ? KINDS
          : SOURCES;
    return values.map((v) => ({ value: v, label: valueText(t, f, v) }));
  };
  const row = (f: AccountFilterField) => ({
    label: label(f),
    summary: draft[f] === "" ? t("accounts.filter.any") : valueText(t, f, draft[f]),
    unset: draft[f] === "",
  });
  const without = (f: AccountFilterField): AccountFilters => ({ ...filters, [f]: "" });
  // CMP-60@PoC AC3, П-5: «Показати закриті» is a group of the filter panel, not a button «Параметри» of its own.
  const [draftClosed, setDraftClosed] = useState(showClosed);
  const chips = [
    ...FILTER_FIELDS.filter((f) => filters[f] !== "").map((f) => ({
      id: f,
      field: label(f),
      value: valueText(t, f, filters[f]),
      text: `${label(f)}: ${valueText(t, f, filters[f])}`,
    })),
    ...(showClosed
      ? [
          {
            id: CLOSED,
            field: t("accounts.filter.display"),
            value: t("accounts.options.showClosed"),
            text: t("accounts.options.showClosed"),
          },
        ]
      : []),
  ];
  return (
    <ListPanelTemplate
      label={t("accounts.toolbar")}
      className="accounts-toolbar"
      search={
        <Field
          label={t("accounts.search.label")}
          labelHidden
          type="search"
          size="search"
          value={query}
          onChange={onQuery}
          placeholder={t("accounts.search.label")}
          prefix={<Icon name="search" size={16} />}
        />
      }
      filters={
        <FilterBar
          count={chips.length}
          chips={chips}
          onRemove={(id) =>
            id === CLOSED ? onShowClosed(false) : onFilters(without(id as AccountFilterField))
          }
          onOpen={() => {
            setDraft(filters);
            setDraftClosed(showClosed);
          }}
          onApply={() => {
            onFilters(draft);
            onShowClosed(draftClosed);
          }}
          onReset={() => {
            onFilters(NO_FILTERS);
            onShowClosed(false);
          }}
        >
          {FILTER_FIELDS.map((f) => (
            <FilterRow key={f} {...row(f)}>
              <FilterChecks
                label={label(f)}
                multiple={false}
                options={options(f)}
                value={draft[f] === "" ? [] : [draft[f]]}
                anyLabel={t("accounts.filter.any")}
                onChange={(v) => setDraft((d) => ({ ...d, [f]: v[0] ?? "" }))}
              />
            </FilterRow>
          ))}
          <FilterGroup label={t("accounts.filter.display")}>
            <FilterChecks
              label={t("accounts.filter.display")}
              options={[{ value: CLOSED, label: t("accounts.options.showClosed") }]}
              value={draftClosed ? [CLOSED] : []}
              onChange={(v) => setDraftClosed(v.includes(CLOSED))}
            />
          </FilterGroup>
        </FilterBar>
      }
    />
  );
}

/** The id of the chip and the value of the check box «Показати закриті». */
const CLOSED = "closed";

/** The search of the list (CMP-60@PoC): the account's name or its institution, any case. */
function nameMatches(a: Account, query: string): boolean {
  const q = query.trim().toLocaleLowerCase();
  return (
    q === "" ||
    a.name.toLocaleLowerCase().includes(q) ||
    (a.institution?.name ?? "").toLocaleLowerCase().includes(q)
  );
}

const ROW_LABEL: Readonly<Record<AccountFilterField, MessageKey>> = {
  kind: "accounts.col.type",
  currency: "accounts.col.currency",
  source: "accounts.col.source",
};
const SOURCES = ["manual", "import"] as const;
const KIND_TEXT: Readonly<Record<string, MessageKey>> = {
  current: "accounts.kind.current",
  savings: "accounts.kind.savings",
  deposit: "accounts.kind.deposit",
  cash: "accounts.kind.cash",
  "credit-card": "accounts.kind.creditCard",
  loan: "accounts.kind.loan",
};

function valueText(t: ReturnType<typeof useT>, f: AccountFilterField, v: string): string {
  if (f === "currency") return v;
  if (f === "source") return t(v === "import" ? "accounts.source.import" : "accounts.source.manual");
  return t(KIND_TEXT[v] ?? "accounts.kind.current");
}

function Groups({
  accounts,
  showClosed,
  summary,
  favourite,
  filters,
  query,
  sort,
  onSort,
}: {
  accounts: readonly Account[];
  filters: AccountFilters;
  query: string;
  sort: SortDirection | null;
  onSort: () => void;
  showClosed: boolean;
  summary: AccountsSummary | null;
  favourite: ReturnType<typeof useFavourite>;
}) {
  const t = useT();
  const shown = accounts.filter((a) => matches(a, filters) && nameMatches(a, query));
  const cash = shown.filter((a) => a.group === "cash");
  const credit = shown.filter((a) => a.group === "credit");
  const closedNone = showClosed && !accounts.some((a) => a.status === "closed");
  return (
    <>
      {closedNone ? (
        <p className="accounts-note ws-muted" role="status">
          {t("accounts.closed.none")}
        </p>
      ) : null}
      {favourite.failed ? (
        <p className="accounts-note" role="alert">
          {t("accounts.favourite.error")}
        </p>
      ) : null}
      {shown.length === 0 && accounts.length > 0 ? (
        <p className="accounts-note ws-muted" role="status">
          {t("accounts.filter.none")}
        </p>
      ) : null}
      {cash.length > 0 ? (
        <AccountGroup
          group="cash"
          accounts={cash}
          summary={summary}
          favourite={favourite}
          sort={sort}
          onSort={onSort}
        />
      ) : null}
      {credit.length > 0 ? (
        <AccountGroup
          group="credit"
          accounts={credit}
          summary={summary}
          favourite={favourite}
          sort={sort}
          onSort={onSort}
        />
      ) : null}
    </>
  );
}

/**
 * FIN-01@PoC (loading), CMP-22@PoC, GRID-02@PoC FR 1 and Е-5 rule 5: the skeleton repeats the loaded page — «Гроші разом»
 * 8 and «Джерела даних» 4 (text lines), then the «Готівкові» and «Кредитні» groups of 12 (a head and rows) — in the
 * same grid and cards, so nothing moves when the accounts arrive. One announcement («Завантаження») for the page.
 */
function AccountsLoading() {
  const t = useT();
  return (
    <div className="accounts-loading">
      <div className="accounts-grid" aria-busy="true">
        <span role="status" className="ws-visually-hidden">
          {t("skeleton.loading")}
        </span>
        <section className="ws-card accounts-money accounts-skeleton" aria-hidden="true">
          <SkeletonShapes variant="text" count={3} />
        </section>
        <section className="ws-card accounts-sources accounts-skeleton" aria-hidden="true">
          <SkeletonShapes variant="text" count={3} />
        </section>
        {GROUPS.map((group) => (
          <section key={group} className="ws-card accounts-group accounts-skeleton" aria-hidden="true">
            <SkeletonShapes variant="text" count={1} />
            <SkeletonShapes variant="row" count={group === "cash" ? 3 : 2} />
          </section>
        ))}
      </div>
    </div>
  );
}

const GROUPS = ["cash", "credit"] as const;

/** Error: «✕ Помилка», what failed, «Спробувати ще раз» and «Код: …» (PocStates); saved data is not touched. */
function AccountsError({ supportId, retry }: { supportId: string | undefined; retry: () => void }) {
  const t = useT();
  return (
    <section className="ws-card accounts-error" role="alert">
      <p className="accounts-error-title">{t("accounts.error.title")}</p>
      <p>{t("accounts.error.body")}</p>
      <Button label={t("accounts.error.retry")} onClick={retry} />
      {supportId ? <p className="ws-muted">{t("accounts.error.code", { code: supportId })}</p> : null}
    </section>
  );
}

/** Empty: «Рахунків ще немає» with «Додати дані з файлів» and «Додати рахунок вручну» (GRID-02@main-flows AC1, EC1). */
/**
 * No active account. FR 22: closed accounts stay reachable through «Показати закриті», so the toolbar stands when the
 * space has any account; with none at all there is nothing to search or filter (ux-guide 11.9).
 */
function NoActive({ seenAny, onAdd, toolbar }: { seenAny: boolean; onAdd: () => void; toolbar: ReactNode }) {
  const view = (withToolbar: boolean) => (
    <div className="accounts-grid">
      {withToolbar ? toolbar : null}
      <AccountsEmpty onAdd={onAdd} />
    </div>
  );
  return seenAny ? view(true) : <ProbeClosed view={view} />;
}

/** Reads the closed accounts too; a failed read keeps the toolbar. */
function ProbeClosed({ view }: { view: (withToolbar: boolean) => ReactNode }) {
  const { state } = useAccounts(true);
  if (state.kind === "loading") return <AccountsLoading />;
  return view(!(state.kind === "ready" && state.data.length === 0));
}

function AccountsEmpty({ onAdd }: { onAdd: () => void }) {
  const t = useT();
  return (
    <div className="ws-card accounts-empty">
      {/* GRID-02@main-flows AC1: «Додати дані з файлів» is the main action, «Додати рахунок вручну» the second one. */}
      <EmptyState
        icon="accounts"
        title={t("accounts.empty.title")}
        text={t("accounts.empty.body")}
        primary={{ label: t("action.importStatement"), icon: "upload", href: hrefFor(IMPORT_WIZARD_PATH) }}
        secondary={{ label: t("accounts.empty.manual"), onClick: onAdd }}
      />
    </div>
  );
}

function AddButton({ primary = false, onClick }: { primary?: boolean; onClick: () => void }) {
  const t = useT();
  return (
    <Button
      // eslint-disable-next-line no-restricted-syntax -- «plus» is the icon name, not a plan
      icon="plus"
      variant={primary ? "tonal" : "secondary"}
      label={t("accounts.add")}
      onClick={onClick}
    />
  );
}
