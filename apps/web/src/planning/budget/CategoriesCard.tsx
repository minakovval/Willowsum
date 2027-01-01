import "./budget.css";
import { useMemo, useRef, useState } from "react";
import { Decimal } from "@willowsum/domain-kernel";
import {
  formatMoneyWhole,
  formatMoneyWholeOrBelow,
  formatPercentOrBelow,
  isBelowUnit,
  useI18n,
  type MessageKey,
  type Translate,
} from "@willowsum/i18n";
import { outcome, useAuthApi } from "../../auth/api.ts";
import type { Category } from "../../categories/api.ts";
import {
  CardFilter,
  Button,
  Field,
  Icon,
  ListPanelTemplate,
  StatusMark,
  statusEntry,
  UsageStatus,
  type CardFilterSection,
  type FilterChipItem,
  Link,
  SortHeader,
  SortLiveRegion,
  useSortAnnouncement,
  useDesign,
  IconButton,
} from "@willowsum/ui";
import { GroupAdd, NameButton, RowMenu, useCategoryActions } from "./CategoryActions.tsx";
import { UnbudgetedMark } from "./UnbudgetedMark.tsx";
import { AddRow, LimitCell, saveLimit, type SavedLimit } from "./LimitEditing.tsx";
import {
  filterCount,
  hasScale,
  matches,
  NO_FILTERS,
  optionalLimits,
  OUTSIDE,
  overspend,
  removeLimit,
  sortRows,
  STATE_VALUES,
  stateValueOf,
  toggled,
  TYPE_VALUES,
  type BudgetView,
  type Filters,
  type Money,
  type Row,
  type Sort,
  type SortKey,
  type StateValue,
  type TypeValue,
} from "./model.ts";

const TYPE_KEYS: Readonly<Record<TypeValue, MessageKey>> = {
  mandatory: "planning.budget.filter.mandatory",
  optional: "planning.budget.filter.optional",
};
const STATE_KEYS: Readonly<Record<StateValue, MessageKey>> = {
  notStarted: "planning.budget.filter.notStarted",
  remaining: "planning.budget.filter.remaining",
  almost: "planning.budget.filter.almost",
  exhausted: "planning.budget.filter.exhausted",
  over: "planning.budget.filter.over",
  outOfPlan: "planning.budget.filter.outOfPlan",
};
const COLUMNS: readonly { key: SortKey; label: MessageKey }[] = [
  { key: "category", label: "planning.budget.col.category" },
  { key: "spent", label: "planning.budget.col.spent" },
  { key: "limit", label: "planning.budget.col.limit" },
  { key: "remaining", label: "planning.budget.col.remaining" },
];
/** FR 7: the toast after a saved limit; `undo` puts the previous limit back with the budget's version at that time. */
export interface LimitToast {
  readonly key: string;
  readonly text: string;
  /** Absent on an error toast: nothing to take back. */
  readonly undo?: ((version: number) => void) | undefined;
  /** `error` — the undo did not go through (CMP-20: an error stays until it is closed). */
  readonly tone?: "error" | undefined;
}

/** «грудня» — the month of a period in the form «з грудня» (genitive in Ukrainian, as the date «1 грудня» has it). */
function monthFrom(locale: string, period: string): string {
  const [year, month] = period.split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, 1));
  const parts = new Intl.DateTimeFormat(locale === "uk" ? "uk-UA" : "en", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).formatToParts(date);
  return parts.find((p) => p.type === "month")?.value ?? "";
}
const SUMMARY_FORMS = ["one", "few", "many", "other"] as const;

/** The count in the words of the interface language: «у 4 категоріях». */
function overIn(t: Translate, locale: string, count: number): string {
  const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en").select(count);
  const form = (SUMMARY_FORMS as readonly string[]).includes(rule) ? rule : "other";
  return t(`planning.budget.sum.overIn.${form}` as MessageKey, { count });
}

/** «Показано 4 з 15 категорій»: the noun follows the total («з 1 категорії», «з 5 категорій»). */
function shownText(t: Translate, locale: string, shown: number, count: number): string {
  const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en").select(count);
  const form = (SUMMARY_FORMS as readonly string[]).includes(rule) ? rule : "other";
  return t(`planning.budget.shown.${form}` as MessageKey, { shown, total: count });
}

/**
 * BUD-02@PoC d) FR 9, FR 19, FR 20 and GRID-04@PoC FR 2: the card «Категорії» of S-121 — the totals row over the
 * table, the groups and categories (a row: the name, the usage bar with the word of its state under it, spent, limit
 * and the remainder), «Поза планом», «Разом», and the quiet filter in the heading (CMP-32 variant «у картці»). An
 * overspent row says «✕ перевищено» and shows the minus amount only in «Залишок»; the filter changes the table only,
 * not the totals row. `plan` — the future month: only the limits, no fact (S-289).
 */
export function CategoriesCard({
  view,
  plan,
  onChanged,
  onToast,
  openLimit,
  onOpenLimit,
}: {
  view: BudgetView;
  plan: boolean;
  /** A row action went through (or the budget changed elsewhere): read the page again. */
  onChanged: () => void;
  /** The page shows the toast: the card is replaced by its skeleton while the page is read again. */
  onToast: (toast: LimitToast) => void;
  /** Tab in a limit field: the category whose limit opens when the page is read again, and how the card takes it. */
  openLimit: string | null;
  onOpenLimit: (categoryId: string | null) => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [, designRef] = useDesign();
  const [failed, setFailed] = useState(false);
  /** FR 7: the group whose «Додати категорію» row is open, and the categories «Нова категорія» made meanwhile. */
  const [adding, setAdding] = useState<string | null>(null);
  const [created, setCreated] = useState<readonly Category[]>([]);
  const startAdding = (groupId: string) => {
    setCreated([]);
    setAdding(groupId);
  };
  const actions = useCategoryActions({
    tree: view.tree,
    onChanged,
    // FR 23: «Нова категорія» of the add row is chosen in it at once; its limit is saved with «✓».
    onCreated: (id) => {
      if (adding === null) return onChanged();
      void outcome(api.GET("/v1/categories/{categoryId}", { params: { path: { categoryId: id } } })).then(
        (o) => (o.ok ? setCreated((c) => [...c, o.data]) : onChanged()),
      );
    },
  });
  /** FR 7: what is typed in the limit cells now, by category: «Залишок» of the row follows it. */
  const [drafts, setDrafts] = useState<Readonly<Record<string, string | null>>>({});
  const setDraft = (id: string, amount: string | null) => setDrafts((d) => ({ ...d, [id]: amount }));
  const toasts = useRef(0);
  const onLimitSaved = (saved: SavedLimit | null) => {
    onChanged();
    if (saved === null) return;
    toasts.current += 1;
    const from = view.period.period;
    onToast({
      key: `${from}-${toasts.current}`,
      text: t("planning.budget.limit.saved", {
        name: saved.name,
        amount: formatMoneyWhole(locale, saved.limit.amount, saved.limit.currency),
        month: monthFrom(locale, from),
      }),
      undo: (version) => {
        void (
          saved.previous === null
            ? removeLimit(api, version, saved.categoryId)
            : saveLimit(api, version, saved.categoryId, saved.previous).then((r) =>
                r === "ok" ? { ok: true as const } : { ok: false as const, kind: "failed" as const },
              )
        ).then((o) => {
          onChanged();
          // A failed undo or a conflict of versions (the budget changed in another window) is never silent.
          if (!o.ok) {
            toasts.current += 1;
            onToast({
              key: `${from}-${toasts.current}`,
              text: t("planning.budget.cat.error"),
              tone: "error",
            });
          }
        });
      },
    });
  };
  /** FR 7, FR 16: limits change in place in the current and a future month, not in a past one (its plan is a snapshot). */
  const editable = view.period.mode !== "past";
  const canEdit = (groupId: string) => editable && groupId !== "none";
  // «Порядок груп» changes the order of two or more groups of expenses («Поза планом» does not move).
  const canReorder =
    editable &&
    view.tree.groups.filter((g) => g.kind === "expense" && g.systemKey !== "outside-plan").length > 1;
  const currency = view.period.totals.limits.currency;
  const treeCategories = useMemo(
    () => new Map(view.tree.groups.flatMap((g) => g.categories).map((c) => [c.id, c])),
    [view],
  );
  /** The «…» of a row (FR 7, FR 22, FR 23); «Без категорії» has none, «Прибрати з бюджету» only a row with a limit. */
  const menuOf = (row: Row) => {
    const category = treeCategories.get(row.id);
    if (!category) return null;
    return (
      <RowMenu
        category={category}
        actions={actions}
        onChanged={onChanged}
        removeFromBudget={
          row.limit === null
            ? null
            : () => {
                setFailed(false);
                void removeLimit(api, view.version, row.id).then((o) => {
                  // A conflict of versions (the budget changed in another window) is answered by reading it again.
                  if (o.ok || (o.kind === "problem" && o.problem.code === "VERSION_CONFLICT")) onChanged();
                  else setFailed(true);
                });
              }
        }
      />
    );
  };
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort | undefined>(undefined);
  const { message: sortMessage, announce } = useSortAnnouncement();
  const money = (m: Money) => formatMoneyWhole(locale, m.amount, m.currency);
  /** FR 19: a remainder never reads as «0 €»; an overspend below one unit says so in words, as it has no «−». */
  const remainder = (m: Money) => {
    const text = formatMoneyWholeOrBelow(locale, m.amount, m.currency);
    return isBelowUnit(m.amount) && new Decimal(m.amount).lt(0)
      ? t("planning.budget.overBy", { amount: text })
      : text;
  };
  const limited = useMemo(() => view.sections.flatMap((s) => s.rows), [view]);
  const all = useMemo(() => [...limited, ...view.outside], [limited, view]);
  const optional = useMemo(() => optionalLimits(limited), [limited]);
  const over = useMemo(() => overspend(limited), [limited]);
  const { totals } = view.period;

  const needle = query.trim().toLocaleLowerCase();
  // CMP-60@PoC: the search of the card narrows the rows by the category's name, together with the filters.
  const nameOk = (r: Row) =>
    needle === "" || (r.name || t("planning.budget.uncategorized")).toLocaleLowerCase().includes(needle);
  const shownIds = new Set(
    all.filter((r) => plan || (matches(r, filters) && nameOk(r))).map((r) => r.id + r.groupId),
  );
  const visible = (r: Row) => shownIds.has(r.id + r.groupId);
  // A group with no categories at all stays (CMP-01 / DS-01 «Рідкі дії з групою»: it shows «Додати категорію» in its row);
  // a group the filters emptied does not.
  const sections = view.sections
    .map((s) => ({ ...s, rows: sortRows(s.rows.filter(visible), sort, locale), bare: s.rows.length === 0 }))
    .filter((s) => s.rows.length > 0 || (s.bare && editable && s.id !== "none"));
  const outside = sortRows(view.outside.filter(visible), sort, locale);
  const shown = shownIds.size;

  const countOf = (pick: (r: Row) => boolean) => all.filter(pick).length;
  const sectionsOfMenu: CardFilterSection[] = [
    {
      id: "type",
      label: t("planning.budget.filter.type"),
      options: TYPE_VALUES.map((v) => ({
        id: v,
        label: t(TYPE_KEYS[v]),
        count: countOf((r) => (r.mandatory ? "mandatory" : "optional") === v),
        checked: filters.type.has(v),
      })),
    },
    {
      id: "state",
      label: t("planning.budget.filter.state"),
      options: STATE_VALUES.map((v) => ({
        id: v,
        label: t(STATE_KEYS[v]),
        count: countOf((r) => stateValueOf(r) === v),
        checked: filters.state.has(v),
      })),
    },
    {
      id: "groups",
      label: t("planning.budget.filter.groups"),
      options: view.sections.map((s) => ({
        id: s.id,
        label: s.name,
        count: s.rows.length,
        checked: filters.groups.has(s.id),
      })),
    },
  ];
  const onToggle = (section: string, id: string) =>
    setFilters((f) =>
      section === "type"
        ? { ...f, type: toggled(f.type, id as TypeValue) }
        : section === "state"
          ? { ...f, state: toggled(f.state, id as StateValue) }
          : { ...f, groups: toggled(f.groups, id) },
    );

  const chips: FilterChipItem[] = [
    ...[...filters.type].map((v) =>
      chip(
        `type:${v}`,
        t("planning.budget.filter.typeField"),
        t(TYPE_KEYS[v]).toLowerCase(),
        "planning.budget.filter.chipType",
      ),
    ),
    ...[...filters.state].map((v) =>
      chip(
        `state:${v}`,
        t("planning.budget.filter.stateField"),
        t(STATE_KEYS[v]).toLowerCase(),
        "planning.budget.filter.chipState",
      ),
    ),
    ...[...filters.groups].map((id) =>
      chip(
        `groups:${id}`,
        t("planning.budget.filter.groupField"),
        view.sections.find((s) => s.id === id)?.name ?? "",
        "planning.budget.filter.chipGroup",
      ),
    ),
  ];
  function chip(id: string, field: string, value: string, key: MessageKey): FilterChipItem {
    return { id, field, value, text: t(key, { value }) };
  }
  const remove = (id: string) => {
    const [axis, value = ""] = id.split(/:(.*)/s);
    onToggle(axis === "groups" ? "groups" : (axis ?? ""), value);
  };
  const reset = () => setFilters(NO_FILTERS);
  const active = filterCount(filters);

  const sortBy = (key: SortKey) =>
    setSort((s) =>
      s?.key === key ? { key, direction: s.direction === "asc" ? "desc" : "asc" } : { key, direction: "asc" },
    );
  const columns = plan ? COLUMNS.filter((c) => c.key === "category" || c.key === "limit") : COLUMNS;
  const cell = (row: Row, key: SortKey) => {
    if (key === "spent") return row.spent ? money(row.spent) : "";
    if (key === "limit") {
      return editable && treeCategories.has(row.id) ? (
        <LimitCell
          row={{ ...row, name: label(row) }}
          version={view.version}
          currency={currency}
          shown={row.limit ? money(row.limit) : ""}
          onDraft={setDraft}
          onSaved={onLimitSaved}
          autoOpen={openLimit === row.id}
          onOpenNext={onOpenLimit}
        />
      ) : row.limit ? (
        money(row.limit)
      ) : null;
    }
    const draft = drafts[row.id];
    if (draft !== undefined && draft !== null && row.spent && new Decimal(draft).gte(0))
      return remainder({
        amount: new Decimal(draft).minus(row.spent.amount).toFixed(),
        currency: row.spent.currency,
      });
    return row.remaining ? remainder(row.remaining) : "";
  };
  /**
   * DS-01@PoC FR 25, AC17: the tooltip and the accessible name of an exceeded bar, «✕ перевищено · −90,00 € (+900 %)» —
   * the row's own overspend and its share of the limit, a whole percent; below one unit or 1 % — «менше 1 €», «менше 1 %».
   */
  const overTipOf = (row: Row) => {
    if (!row.remaining || !row.limit || !new Decimal(row.limit.amount).gt(0)) return undefined;
    const remaining = new Decimal(row.remaining.amount);
    if (!remaining.lt(0)) return undefined;
    const share = remaining.abs().div(row.limit.amount).times(100);
    const text = t("status.usage.overTip", {
      // Below one unit the amount has no «−»: «перевищено» already says which way it went.
      amount: formatMoneyWholeOrBelow(locale, row.remaining.amount, row.remaining.currency),
      percent: formatPercentOrBelow(
        locale,
        share.toFixed(),
        share.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0),
        {
          signed: true,
        },
      ),
    });
    return `${statusEntry("a.over").marker} ${text}`;
  };
  const label = (row: Row) => row.name || t("planning.budget.uncategorized");

  return (
    <section ref={designRef} className="ws-card bud-card" aria-labelledby="bud-cat-title">
      <div className="bud-cat-head">
        <h2 id="bud-cat-title" className="ws-text-heading-3 bud-card-title">
          {t("planning.budget.categories.title")}
        </h2>
        {canReorder ? (
          <Button
            size="sm"
            label={t("planning.budget.group.reorder.title")}
            onClick={actions.reorderGroups}
          />
        ) : null}
      </div>
      {plan ? null : (
        <ListPanelTemplate
          label={t("planning.budget.toolbar")}
          search={
            <Field
              label={t("planning.budget.search.label")}
              labelHidden
              type="search"
              size="search"
              value={query}
              onChange={setQuery}
              placeholder={t("planning.budget.search.label")}
              prefix={<Icon name="search" size={16} />}
            />
          }
          filters={
            <CardFilter
              count={active}
              sections={sectionsOfMenu}
              onToggle={onToggle}
              onReset={reset}
              shown={shown}
              all={all.length}
              chips={chips}
              onRemove={remove}
            />
          }
        />
      )}
      {failed ? (
        <p role="alert" className="bud-note">
          {t("planning.budget.cat.error")}
        </p>
      ) : null}
      {plan ? null : (
        <dl className="bud-summary">
          <div>
            <dt>{t("planning.budget.sum.spent")}</dt>
            <dd>{totals.spent ? money(totals.spent) : ""}</dd>
            <dd className="bud-sub">{t("planning.budget.sum.spentOf", { limit: money(totals.limits) })}</dd>
          </div>
          {over ? (
            <div>
              <dt>{t("planning.budget.sum.over")}</dt>
              <dd>{formatMoneyWholeOrBelow(locale, over.amount, over.currency)}</dd>
              <dd className="bud-sub">{overIn(t, locale, over.count)}</dd>
            </div>
          ) : null}
        </dl>
      )}
      {plan ? null : <SortLiveRegion message={sortMessage} />}
      <table className="bud-table">
        <thead>
          <tr>
            {columns.map((c) =>
              plan ? (
                <th key={c.key} scope="col">
                  {t(c.label)}
                </th>
              ) : (
                <SortHeader
                  key={c.key}
                  label={t(c.label)}
                  title={t("planning.budget.sort.by", { column: t(c.label) })}
                  direction={sort?.key === c.key ? sort.direction : undefined}
                  onSort={(next) => {
                    sortBy(c.key);
                    announce(t(c.label), next);
                  }}
                />
              ),
            )}
            <th scope="col">
              <span className="ws-visually-hidden">{t("categories.more")}</span>
            </th>
          </tr>
        </thead>
        {sections.map((s) => (
          <tbody key={s.id} data-group={s.id}>
            <tr className="bud-group">
              {/* The name alone is the header's accessible name, not «Перейменувати: …» of its button. */}
              <th
                scope="colgroup"
                aria-label={s.name}
                colSpan={canEdit(s.id) ? columns.length : columns.length + 1}
              >
                {canEdit(s.id) ? (
                  <NameButton name={s.name} onRename={() => actions.renameGroup(s.id, s.name)} />
                ) : (
                  s.name
                )}
              </th>
              {canEdit(s.id) ? (
                <td className="bud-group-add">
                  <GroupAdd group={s.name} onAdd={() => startAdding(s.id)} />
                </td>
              ) : null}
            </tr>
            {/* FR 7 (owner, 2026-11-26): the row to add is the first of the group, right under its heading. */}
            {adding === s.id ? (
              <AddRow
                view={view}
                groupId={s.id}
                columns={columns.slice(1).map((c) => c.key)}
                created={created}
                onNew={(groupId) => actions.addTo(groupId)}
                onCancel={() => setAdding(null)}
                onSaved={() => {
                  setAdding(null);
                  onChanged();
                }}
              />
            ) : null}
            {s.bare && adding !== s.id ? (
              <tr className="bud-group-empty">
                <td colSpan={columns.length + 1}>
                  <span className="ws-muted">{t("planning.budget.group.empty")}</span>{" "}
                  <Button
                    variant="quiet"
                    size="sm"
                    // eslint-disable-next-line no-restricted-syntax -- «plus» is the icon name, not a plan
                    icon="plus"
                    label={t("planning.budget.cat.add")}
                    ariaLabel={t("planning.budget.cat.add.menu", { group: s.name })}
                    onClick={() => startAdding(s.id)}
                  />
                </td>
              </tr>
            ) : null}
            {s.rows.map((row) => {
              const overTip = overTipOf(row);
              return (
                <tr key={row.id} data-state={row.state ?? undefined}>
                  <th scope="row">
                    <span className="bud-name">
                      {label(row)}
                      {row.mandatory ? <StatusMark id="v.mandatory" /> : null}
                    </span>
                    {!plan && row.spent && row.limit && hasScale(row) ? (
                      <UsageStatus
                        spent={row.spent.amount}
                        limit={row.limit.amount}
                        mandatory={row.mandatory}
                        optionalLimits={optional}
                        {...(overTip !== undefined ? { overTip } : {})}
                      />
                    ) : !plan && row.state && row.state !== "outOfPlan" && row.state !== "limitReached" ? (
                      <StatusMark id={`a.${row.state}`} />
                    ) : null}
                  </th>
                  {columns.slice(1).map((c) => (
                    <td key={c.key} data-col={c.key}>
                      {cell(row, c.key)}
                    </td>
                  ))}
                  <td className="bud-menu">{menuOf(row)}</td>
                </tr>
              );
            })}
          </tbody>
        ))}
        {outside.length > 0 ? (
          <tbody data-group={OUTSIDE}>
            <tr className="bud-group">
              <th scope="colgroup" colSpan={columns.length + 1}>
                <StatusMark id="v.outOfPlan" />
                <IconButton
                  icon="info"
                  label={t("info.about", { name: t("status.v.outOfPlan") })}
                  tooltip={t("planning.budget.outside.note")}
                />
              </th>
            </tr>
            {outside.map((row) => (
              <tr key={row.id} data-state="outOfPlan">
                <th scope="row">
                  <span className="bud-name">
                    {label(row)}
                    {row.mandatory ? <StatusMark id="v.mandatory" /> : null}
                    {/* FR 25: every row of «Поза планом» is out of the budget — it has no limit. */}
                    {treeCategories.has(row.id) ? <UnbudgetedMark /> : null}
                  </span>
                </th>
                {columns.slice(1).map((c) => (
                  <td key={c.key} data-col={c.key}>
                    {cell(row, c.key)}
                  </td>
                ))}
                <td className="bud-menu">{menuOf(row)}</td>
              </tr>
            ))}
          </tbody>
        ) : null}
        {sections.length === 0 && outside.length === 0 ? (
          <tbody>
            <tr>
              <td colSpan={columns.length + 1}>{t("planning.budget.noMatch")}</td>
            </tr>
          </tbody>
        ) : null}
        <tfoot>
          <tr className="bud-total ws-total-row">
            <th scope="row">{t("planning.budget.total")}</th>
            {columns.slice(1).map((c) => (
              <td key={c.key} data-col={c.key}>
                {c.key === "spent" && totals.spent ? money(totals.spent) : null}
                {c.key === "limit" ? money(totals.limits) : null}
                {c.key === "remaining" && totals.remaining ? remainder(totals.remaining) : null}
              </td>
            ))}
            <td />
          </tr>
        </tfoot>
      </table>
      {plan || (active === 0 && needle === "") ? null : (
        <p className="bud-foot">
          <span className="bud-note">{shownText(t, locale, shown, all.length)}</span>
          <Link
            className="ws-card-filter-reset"
            onClick={() => {
              reset();
              setQuery("");
            }}
          >
            {t("planning.budget.resetFilters")}
          </Link>
        </p>
      )}
      {actions.dialogs}
    </section>
  );
}
