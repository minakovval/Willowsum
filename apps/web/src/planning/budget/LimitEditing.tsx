import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { formatMoneyWhole, useI18n } from "@willowsum/i18n";
import { Decimal } from "@willowsum/domain-kernel";
import { AmountField, Checkbox, IconButton, Link, SearchSelect, type SearchGroup } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import type { Category } from "../../categories/api.ts";
import type { BudgetView, Money, Row } from "./model.ts";

/**
 * BUD-02@PoC FR 7, AC 12: the limit of a category is set, changed and added on the page «Бюджет» in place, with no modal
 * dialog and no popover: `LimitCell` edits the limit of a row in its cell («Задати ліміт» of a row of «Поза планом» too);
 * `AddRow` — «Додати категорію» in the heading of a group (board ScreenBudget № 12): the list of the app («Поза планом ·
 * є витрати», «Без ліміту», «Нова категорія»), the switch «обов’язкова», the limit field with the 3-month average as its
 * hint and «✓» / «✕». A change goes through `PATCH /v1/budget/plan` with the version the user saw and is effective from
 * the current period (the server's rule); «обов’язкова» is the category's attribute (BUD-01), saved on it.
 */

/** `PATCH /v1/budget/plan` with one limit; a conflict of versions is answered by reading the page again. */
export async function saveLimit(
  api: ReturnType<typeof useAuthApi>,
  version: number,
  categoryId: string,
  amount: Money,
): Promise<"ok" | "conflict" | "failed"> {
  const o = await outcome(
    api.PATCH("/v1/budget/plan", { body: { version, limits: [{ categoryId, amount }] } }),
  );
  if (o.ok) return "ok";
  return o.kind === "problem" && o.problem.code === "VERSION_CONFLICT" ? "conflict" : "failed";
}

/** What a saved limit tells the page: the toast «Ліміт «Кафе» — 300 € з грудня · Скасувати» is made from it. */
export interface SavedLimit {
  readonly categoryId: string;
  readonly name: string;
  readonly limit: Money;
  /** The limit before the change, `null` — there was none; «Скасувати» puts it back. */
  readonly previous: Money | null;
}

/**
 * BUD-02@PoC FR 7, AC 12 (board ScreenBudget № 10): the limit of a row is edited in its own cell — a click on the sum or
 * the pencil «Змінити ліміт» (shown on hover or focus of the row, its place is kept) turns the sum into a 32 px field with
 * «✓ Зберегти (Enter)» and «✕ Скасувати (Esc)» beside it; the place of both is reserved in every row, so the number in the
 * field stands under the sums of the other rows. An error is under the field in the same cell (the field stays, «✓» is
 * inactive); Tab saves and opens the limit of the next category; a click outside the cell saves, as in a spreadsheet.
 * `onDraft` tells the row what is typed, so «Залишок» is counted while typing.
 */
export function LimitCell({
  row,
  version,
  currency,
  shown,
  onDraft,
  onSaved,
  autoOpen,
  onOpenNext,
}: {
  row: Row;
  version: number;
  currency: string;
  /** The sum as the table shows it (whole units, DS-04). */
  shown: string;
  onDraft: (categoryId: string, amount: string | null) => void;
  /** Saved (`saved`), or the budget changed elsewhere (`null`): read the page again. */
  onSaved: (saved: SavedLimit | null) => void;
  /** Tab of the limit before opens this one; it is asked of the page, whose card is replaced while it is read again. */
  autoOpen: boolean;
  /** The category whose limit opens next (`null` — taken): the page keeps it over the reading. */
  onOpenNext: (categoryId: string | null) => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const wrap = useRef<HTMLSpanElement>(null);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<string | null>(null);
  const typed = useRef<{ value: string | null; problem: boolean }>({ value: null, problem: false });
  const closed = useRef(true);
  const [problem, setProblem] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const set = row.limit === null;
  const label = t(set ? "planning.budget.limit.setOf" : "planning.budget.limit.editOf", { name: row.name });
  const negative = value !== null && new Decimal(value).lt(0);
  const invalid = problem || negative;

  const begin = (amount: string | null) => {
    typed.current = { value: amount, problem: false };
    closed.current = false;
    setValue(amount);
    setProblem(false);
    setFailed(false);
    setEditing(true);
    onDraft(row.id, amount);
  };
  const open = () => begin(row.limit?.amount ?? null);
  const askedOpen = useRef(false);
  useEffect(() => {
    if (!autoOpen) {
      askedOpen.current = false;
      return;
    }
    if (askedOpen.current) return;
    askedOpen.current = true;
    onOpenNext(null);
    begin(row.limit?.amount ?? null);
    // Once per request: `begin` and the row are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpen]);
  const stop = () => {
    closed.current = true;
    setEditing(false);
    onDraft(row.id, null);
  };
  useEffect(() => {
    if (!editing) return;
    const input = wrap.current?.querySelector("input");
    input?.focus();
    input?.select();
  }, [editing]);

  /** Saves what is typed; `true` — the field is closed (saved, or nothing changed). */
  const commit = async (): Promise<boolean> => {
    if (closed.current || busy) return false;
    const { value: amount, problem: bad } = typed.current;
    if (bad || (amount !== null && new Decimal(amount).lt(0))) return false;
    if (amount === null || (row.limit !== null && new Decimal(amount).eq(row.limit.amount))) {
      stop();
      return true;
    }
    setBusy(true);
    setFailed(false);
    const r = await saveLimit(api, version, row.id, { amount, currency });
    setBusy(false);
    if (r === "failed") {
      setFailed(true);
      return false;
    }
    stop();
    onSaved(
      r === "ok"
        ? { categoryId: row.id, name: row.name, limit: { amount, currency }, previous: row.limit }
        : null,
    );
    return true;
  };
  /** Tab: the limit of the next category in the table opens after this one is saved. */
  const nextOpener = (): HTMLElement | undefined => {
    const own = wrap.current;
    const all = own?.closest("table")?.querySelectorAll<HTMLElement>("[data-limit-open]");
    return Array.from(all ?? []).find(
      (el) =>
        own !== null &&
        own !== undefined &&
        own.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  };
  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (!editing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      stop();
    } else if (e.target instanceof HTMLInputElement) {
      if (e.key === "Enter") {
        e.preventDefault();
        void commit();
      } else if (e.key === "Tab" && !e.shiftKey) {
        const next = nextOpener();
        if (next) {
          e.preventDefault();
          void commit().then((done) => {
            if (done) onOpenNext(next.dataset.limitOpen ?? null);
          });
        }
      }
    }
  };
  const keepFocus = (e: MouseEvent) => e.preventDefault();

  return (
    <span
      className="bud-limit-cell"
      ref={wrap}
      data-editing={editing || undefined}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        if (editing && !e.currentTarget.contains(e.relatedTarget as Node | null)) void commit();
      }}
    >
      <span className="bud-limit-main">
        {editing ? (
          <AmountField
            label={t("planning.budget.limit.field")}
            labelHidden
            size="cell"
            currency={currency}
            value={value}
            error={negative ? t("planning.budget.limit.negative") : undefined}
            onChange={(v, p) => {
              typed.current = { value: v, problem: p !== null };
              setValue(v);
              setProblem(p !== null);
              onDraft(row.id, v);
            }}
          />
        ) : set ? (
          <Link className="ws-card-filter-reset" aria-label={label} data-limit-open={row.id} onClick={open}>
            {t("planning.budget.limit.set")}
          </Link>
        ) : (
          <span className="bud-limit-value" onClick={open}>
            {shown}
          </span>
        )}
      </span>
      <span className="bud-limit-slot">
        {editing ? (
          <>
            <IconButton
              icon="check"
              label={t("planning.budget.limit.save")}
              aria-disabled={invalid || busy || undefined}
              onMouseDown={keepFocus}
              onClick={() => void commit()}
            />
            <IconButton
              icon="close"
              label={t("planning.budget.limit.cancel")}
              onMouseDown={keepFocus}
              onClick={stop}
            />
          </>
        ) : set ? null : (
          <IconButton
            icon="edit"
            className="bud-limit-edit"
            label={label}
            tooltip={t("planning.budget.limit.edit")}
            data-limit-open={row.id}
            onClick={open}
          />
        )}
      </span>
      {failed ? (
        <span role="alert" className="bud-limit-error">
          {t("planning.budget.cat.error")}
        </span>
      ) : null}
    </span>
  );
}

/** What the add row offers: the categories of «Поза планом» with spending, then those without a limit. */
export interface AddChoices {
  readonly outside: readonly { readonly category: Category; readonly spent: Money }[];
  readonly noLimit: readonly Category[];
}

/**
 * The choices of the add row (FR 7): «Поза планом · є витрати» — the rows of «Поза планом» with spending this month, in
 * their order; then every other expense category of the tree without a limit, not hidden, in the tree's order.
 * `created` — a category «Нова категорія» just made, not in the tree read before it.
 */
export function addChoices(view: BudgetView, created: readonly Category[]): AddChoices {
  const limited = new Set(view.sections.flatMap((s) => s.rows.map((r) => r.id)));
  const all = [...view.tree.groups.flatMap((g) => g.categories), ...created];
  const byId = new Map(all.map((c) => [c.id, c]));
  const outside: { category: Category; spent: Money }[] = [];
  for (const r of view.outside) {
    const c = byId.get(r.id);
    if (c && c.kind === "expense" && !c.hidden && r.spent && new Decimal(r.spent.amount).gt(0))
      outside.push({ category: c, spent: r.spent });
  }
  const taken = new Set([...limited, ...outside.map((o) => o.category.id)]);
  const noLimit = all.filter((c) => c.kind === "expense" && !c.hidden && !taken.has(c.id));
  return { outside, noLimit };
}

/**
 * The editable row «Додати категорію» at the bottom of a group (FR 7, board PocPlanBudgetAddCat). «Нова категорія»
 * opens the dialog of a new category in this group (FR 23); the new one is chosen in the list at once.
 */
export function AddRow({
  view,
  groupId,
  columns,
  created,
  onNew,
  onCancel,
  onSaved,
}: {
  view: BudgetView;
  groupId: string;
  /** The columns after «Категорія» (the limit field goes under «Ліміт»); then the menu column takes ✓ and ✕. */
  columns: readonly string[];
  /** Categories «Нова категорія» made while the row is open (the newest last: it is the one chosen). */
  created: readonly Category[];
  onNew: (groupId: string) => void;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const currency = view.period.totals.limits.currency;
  const choices = addChoices(view, created);
  const [picked, setPicked] = useState<string>("");
  const newest = created[created.length - 1]?.id ?? null;
  const [seen, setSeen] = useState<string | null>(null);
  if (newest !== seen) {
    setSeen(newest);
    if (newest !== null) setPicked(newest);
  }
  const [value, setValue] = useState<string | null>(null);
  const [problem, setProblem] = useState(false);
  const [mandatory, setMandatory] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const averages = useAverages();
  const all = [...choices.outside.map((o) => o.category), ...choices.noLimit];
  const category = all.find((c) => c.id === picked) ?? null;
  const essential = mandatory ?? category?.essential === true;
  const average = category ? averages.get(category.id) : undefined;
  const money = (m: Money) => formatMoneyWhole(locale, m.amount, m.currency);
  const groups: SearchGroup[] = [
    ...(choices.outside.length > 0
      ? [
          {
            id: "outside",
            title: t("planning.budget.cat.add.outside"),
            options: choices.outside.map((o) => ({
              value: o.category.id,
              label: o.category.name,
              secondary: money(o.spent),
            })),
          },
        ]
      : []),
    ...(choices.noLimit.length > 0
      ? [
          {
            id: "noLimit",
            title: t("planning.budget.cat.add.noLimit"),
            options: choices.noLimit.map((c) => ({ value: c.id, label: c.name })),
          },
        ]
      : []),
  ];
  const ready = category !== null && value !== null && !problem && !busy;
  const confirm = async () => {
    if (!ready || !category || value === null) return;
    setBusy(true);
    setFailed(false);
    const r = await saveLimit(api, view.version, category.id, { amount: value, currency });
    if (r === "ok" && essential !== (category.essential === true)) {
      const o = await outcome(
        api.PATCH("/v1/categories/{categoryId}", {
          params: { path: { categoryId: category.id } },
          body: { essential },
        }),
      );
      if (!o.ok) {
        setBusy(false);
        setFailed(true);
        return;
      }
    }
    setBusy(false);
    if (r === "failed") setFailed(true);
    else onSaved();
  };
  return (
    <tr className="bud-add-row" aria-label={t("planning.budget.cat.add.row")}>
      <th scope="row">
        <SearchSelect
          className="bud-add-category"
          label={t("planning.budget.cat.add.category")}
          searchLabel={t("planning.budget.cat.add.search")}
          placeholder={t("planning.budget.cat.add.category")}
          groups={groups}
          value={picked}
          showLeading={false}
          onChange={(v) => {
            setPicked(v);
            setMandatory(null);
          }}
          create={{ label: t("planning.budget.cat.new"), onCreate: () => onNew(groupId) }}
        />
        <Checkbox
          label={t("planning.budget.cat.add.mandatory")}
          checked={essential}
          disabled={category === null}
          onChange={setMandatory}
        />
      </th>
      {columns.map((key) =>
        key === "limit" ? (
          <td key={key} className="bud-add-limit">
            <AmountField
              label={t("planning.budget.limit.field")}
              labelHidden
              size="cell"
              currency={currency}
              value={value}
              placeholder={
                average ? t("planning.budget.cat.add.average", { amount: money(average) }) : undefined
              }
              onChange={(v, p) => {
                setValue(v);
                setProblem(p !== null);
              }}
            />
          </td>
        ) : (
          <td key={key} />
        ),
      )}
      <td className="bud-add-cells">
        <IconButton
          icon="check"
          label={t("planning.budget.limit.save")}
          onClick={() => void confirm()}
          aria-disabled={!ready || undefined}
        />
        <IconButton icon="close" label={t("planning.budget.limit.cancel")} onClick={onCancel} />
        {failed ? (
          <span role="alert" className="bud-note">
            {t("planning.budget.cat.error")}
          </span>
        ) : null}
      </td>
    </tr>
  );
}

/**
 * The 3-month averages of the expense categories for the placeholder of the limit field (FR 7: «підказка середніх
 * витрат за 3 міс. у полі») — the same figures the wizard shows (`GET /v1/budget/wizard`); none without the history, and
 * none from a base that does not end with the last month: a placeholder has no room to say how old it is.
 */
function useAverages(): ReadonlyMap<string, Money> {
  const api = useAuthApi();
  const [averages, setAverages] = useState<ReadonlyMap<string, Money>>(new Map());
  useEffect(() => {
    let live = true;
    void outcome(api.GET("/v1/budget/wizard")).then((o) => {
      if (live && o.ok && !o.data.fromSpending.outdated)
        // A category with regular payments and no spending is in the list with 0: no hint for it.
        setAverages(
          new Map(
            o.data.fromSpending.categories
              .filter((c) => new Decimal(c.average.amount).gt(0))
              .map((c) => [c.categoryId, c.average]),
          ),
        );
    });
    return () => {
      live = false;
    };
  }, [api]);
  return averages;
}
