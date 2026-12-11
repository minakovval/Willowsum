import { useState } from "react";
import { useAuthApi, outcome } from "../auth/api.ts";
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
} from "@willowsum/ui";
import { ACCOUNTS, IMPORT_WIZARD_PATH, childPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { AppLayout } from "../pages/AppLayout.tsx";
import { EmptyState } from "../pages/SectionPage.tsx";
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

/**
 * S-050 «Рахунки» (FIN-01@PoC c), GRID-02@PoC FR 1; canvas PocMoneyAccounts, PocMoneyAccountsStale): the header with
 * «Імпортувати виписку» and «Додати рахунок» and no tabs, «Гроші разом» 8 + «Джерела даних» 4, the list toolbar,
 * then the groups «Готівкові» and «Кредитні» on the full 12 columns. No brokerage accounts in «Гроші».
 */
export function AccountsPage({ creating = false, today }: { creating?: boolean; today?: string }) {
  const t = useT();
  const api = useAuthApi();
  const title = t(ACCOUNTS.label);
  useDocumentTitle(title);
  const [showClosed, setShowClosed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [filters, setFilters] = useState<AccountFilters>(NO_FILTERS);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortDirection | null>(null);
  const accounts = useAccounts(showClosed);
  const summary = useAccountsSummary();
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
        <div className="accounts-head-actions">
          <Button label={t("action.importStatement")} icon="upload" href={hrefFor(IMPORT_WIZARD_PATH)} />
          <AddButton primary onClick={add} />
        </div>
      </div>
      {off ? (
        <EmptyState icon={ACCOUNTS.icon} />
      ) : accounts.state.kind === "loading" ? (
        <AccountsLoading />
      ) : accounts.state.kind === "error" ? (
        <AccountsError supportId={accounts.state.supportId} retry={accounts.retry} />
      ) : none ? (
        <div className="accounts-grid">
          {/* FR 22: closed accounts stay reachable through «Показати закриті» even when no account is active. */}
          <Toolbar
            showClosed={showClosed}
            onShowClosed={setShowClosed}
            filters={filters}
            onFilters={setFilters}
            query={query}
            onQuery={setQuery}
            accounts={[]}
          />
          <AccountsEmpty onAdd={add} />
        </div>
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
            onSort={() => setSort((d) => (d === "asc" ? "desc" : "asc"))}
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
              onClose={() => {
                window.location.hash = hrefFor(ACCOUNTS.path);
              }}
              onCreated={() => {
                // FLW-34@PoC AC4 (owner decision 2026-12-03) with FIN-01@PoC FR 6: only the first account of a space
                // with no budget yet opens its creation; every later account returns to the list.
                void firstAccountWithoutBudget(api).then((open) => {
                  window.location.hash = hrefFor(open ? childPath("budgetNew") : ACCOUNTS.path);
                });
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

/** The account just saved is the only one of the space and the space has no budget (read errors: no). */
async function firstAccountWithoutBudget(api: ReturnType<typeof useAuthApi>): Promise<boolean> {
  const list = await outcome(
    api.GET("/v1/accounts", { params: { query: { limit: 2, includeClosed: "true" } } }),
  );
  if (!list.ok || list.data.items.length > 1) return false;
  return (await budgetExists(api)) === false;
}

/** Whether the space has a budget; `null` when it cannot be read (then the person returns to «Рахунки»). */
async function budgetExists(api: ReturnType<typeof useAuthApi>): Promise<boolean | null> {
  const o = await outcome(api.GET("/v1/budget"));
  return o.ok ? o.data.budget !== null : null;
}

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

/** Empty: «Ще немає рахунків» with «Додати рахунок» and «Імпортувати виписку» (FIN-01, GRID-02 EC1). */
function AccountsEmpty({ onAdd }: { onAdd: () => void }) {
  const t = useT();
  return (
    <section className="ws-card accounts-empty" aria-labelledby="accounts-empty-title">
      <Icon name="accounts" size={40} tone="muted" />
      <h2 id="accounts-empty-title" className="ws-text-heading-3">
        {t("accounts.empty.title")}
      </h2>
      <p className="ws-muted">{t("accounts.empty.body")}</p>
      <div className="accounts-head-actions">
        <Button label={t("action.importStatement")} icon="upload" href={hrefFor(IMPORT_WIZARD_PATH)} />
        {/* One primary action per screen (CMP-01 AC1): the header's «Додати рахунок» is the primary one. */}
        <AddButton onClick={onAdd} />
      </div>
    </section>
  );
}

function AddButton({ primary = false, onClick }: { primary?: boolean; onClick: () => void }) {
  const t = useT();
  return (
    <Button
      // eslint-disable-next-line no-restricted-syntax -- «plus» is the icon name, not a plan
      icon="plus"
      variant={primary ? "primary" : "secondary"}
      label={t("accounts.add")}
      onClick={onClick}
    />
  );
}
