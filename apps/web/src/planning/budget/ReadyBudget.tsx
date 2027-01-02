import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatMoney, useI18n, type MessageKey } from "@willowsum/i18n";
import { Decimal } from "@willowsum/domain-kernel";
import { AmountField, Button, Card, IconButton, Select } from "@willowsum/ui";
import { RowMenu, useCategoryActions, type CategoryActions } from "./CategoryActions.tsx";
import { SpendableLine, type AllocationState } from "./Distribution.tsx";
import { IncomeBlock } from "./IncomeBlock.tsx";
import type { IncomeRow, Money, Start, Tree, Wizard, WizardCategory, WizardGroup } from "./wizard.ts";
import { genitive, monthWord, OutdatedBase, rangeOf } from "./wizardText.tsx";

const NEW = "__new";

/**
 * BUD-02@PoC FR 2 (owner, 2027-01-01): the ready budget of one page — the suggested limits and income plan, changed in
 * place, and the summary of the server (`POST /v1/budget/allocation`): the screen computes no sum or difference.
 */
export function ReadyBudget({
  wizard,
  currency,
  groups,
  tree,
  refresh,
  incomes,
  onIncomes,
  onIncomeProblem,
  onAdding,
  limits,
  kept,
  removed,
  onLimit,
  onProblemGone,
  onRemove,
  onAdd,
  alloc,
  invalid,
  start,
  blocked,
  busy,
  error,
  onSubmit,
  onOtherWay,
  startOver,
  money,
}: {
  wizard: Wizard;
  currency: string;
  groups: readonly WizardGroup[];
  tree: Tree;
  refresh: () => Promise<void>;
  incomes: readonly IncomeRow[];
  onIncomes: (rows: readonly IncomeRow[]) => void;
  onIncomeProblem: (id: string, problem: boolean) => void;
  onAdding: (filled: boolean) => void;
  limits: ReadonlyMap<string, string | null>;
  /** Rows that stay without an amount. */
  kept: ReadonlySet<string>;
  removed: ReadonlySet<string>;
  onLimit: (id: string, v: string | null, problem: boolean) => void;
  /** The unparsed text of a limit is gone; the stored amount stays as it is now. */
  onProblemGone: (id: string) => void;
  onRemove: (id: string) => void;
  onAdd: (id: string) => void;
  alloc: AllocationState;
  /** An amount on the page does not parse. */
  invalid: boolean;
  start: Start | null;
  /** Why the budget cannot be created now; null — it can. */
  blocked: string | null;
  busy: boolean;
  error: ReactNode;
  onSubmit: () => void;
  onOtherWay: () => void;
  /** «Почати спочатку», while something is typed. */
  startOver: ReactNode;
  money: (m: Money) => string;
}) {
  const { t, locale } = useI18n();
  const [choosing, setChoosing] = useState(false);
  // Where the focus goes once the rows have changed: a category id (its amount) or the «Додати категорію» button.
  const [focus, setFocus] = useState<string | null>(null);
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus === null) return;
    const target = page.current?.querySelector<HTMLElement>(
      focus === NEW
        ? "[data-add] :is(button, select, [role='combobox'])"
        : `[data-category="${focus}"] input`,
    );
    if (!target) return;
    target.focus();
    setFocus(null);
    // The row may arrive later (a new category comes with the next read), so each of these runs it again.
  }, [focus, choosing, tree, limits, kept, removed]);
  const add = (id: string) => {
    onAdd(id);
    setChoosing(false);
    setFocus(id);
  };
  const actions = useCategoryActions({
    tree,
    onChanged: () => void refresh(),
    onCreated: (id) => void refresh().then(() => add(id)),
  });
  const categories = tree.groups.flatMap((g) => g.categories);
  const all = groups.flatMap((g) => g.categories);
  const shown = (c: WizardCategory) => !removed.has(c.id) && (!!limits.get(c.id) || kept.has(c.id));
  const essential = (c: WizardCategory) => categories.find((x) => x.id === c.id)?.essential === true;
  const must = all.filter((c) => shown(c) && essential(c));
  const rest = all.filter((c) => shown(c) && !essential(c));
  const free = all.filter((c) => !shown(c));
  const period = start?.from ?? wizard.today;
  const base = wizard.fromSpending.base;

  const adder = choosing ? (
    <div className="bud-wiz-income-add" data-add>
      <Select
        label={t("planning.budget.ready.add.label")}
        value=""
        onChange={(v) => {
          if (v === NEW) {
            setChoosing(false);
            actions.add();
          } else if (v !== "") add(v);
        }}
        options={[
          ...free.map((c) => ({ value: c.id, label: c.name })),
          { value: NEW, label: t("planning.budget.ready.add.new") },
        ]}
      />
      <IconButton
        icon="close"
        label={t("planning.budget.wizard.cancel")}
        onClick={() => {
          setChoosing(false);
          setFocus(NEW);
        }}
      />
    </div>
  ) : (
    <div className="bud-ready-add" data-add>
      <Button
        variant="quiet"
        label={t("planning.budget.ready.add")}
        onClick={() => {
          setChoosing(true);
          setFocus(NEW);
        }}
      />
    </div>
  );
  const rows = (list: readonly WizardCategory[]) => (
    <Rows
      list={list}
      currency={currency}
      limits={limits}
      onLimit={onLimit}
      tree={tree}
      actions={actions}
      money={money}
      onChanged={(id) => {
        onProblemGone(id);
        void refresh();
      }}
      onRemove={(id) => {
        onRemove(id);
        setFocus(NEW);
      }}
    />
  );

  return (
    <div className="bud-ready-page" ref={page}>
      <header className="bud-ready-head">
        <h2 id="bud-wiz-h" className="ws-text-heading-2">
          {t("planning.budget.ready.title", { month: monthWord(t, locale, period.slice(0, 7)) })}
        </h2>
        {base ? (
          <p className="ws-muted">
            {t("planning.budget.ready.lead", { months: rangeOf(t, locale, base, wizard.today) })}
          </p>
        ) : null}
        <OutdatedBase wizard={wizard} />
      </header>
      <div className="bud-ready-lists">
        <Card title={t("planning.budget.ready.income")}>
          <IncomeBlock
            wizard={wizard}
            currency={currency}
            tree={tree}
            refresh={refresh}
            spending
            inCard
            incomes={incomes}
            onIncomes={onIncomes}
            onIncomeProblem={onIncomeProblem}
            onAdding={onAdding}
            money={money}
          />
        </Card>
        {must.length > 0 ? <Card title={t("planning.budget.ready.essential")}>{rows(must)}</Card> : null}
        {rest.length > 0 ? (
          <Card title={t("planning.budget.ready.rest")}>
            {rows(rest)}
            {adder}
          </Card>
        ) : (
          adder
        )}
      </div>
      <Summary
        alloc={alloc}
        invalid={invalid}
        withRest={rest.length > 0}
        start={start}
        blocked={blocked}
        busy={busy}
        error={error}
        onSubmit={onSubmit}
        onOtherWay={onOtherWay}
        startOver={startOver}
        money={money}
      />
      {actions.dialogs}
    </div>
  );
}

function Rows({
  list,
  currency,
  limits,
  onLimit,
  tree,
  actions,
  onChanged,
  onRemove,
  money,
}: {
  list: readonly WizardCategory[];
  currency: string;
  limits: ReadonlyMap<string, string | null>;
  onLimit: (id: string, v: string | null, problem: boolean) => void;
  tree: Tree;
  actions: CategoryActions;
  onChanged: (id: string) => void;
  onRemove: (id: string) => void;
  money: (m: Money) => string;
}) {
  const { t } = useI18n();
  // A field mounts again with the stored amount, so its unparsed text goes together with its problem. «Обов'язкова»
  // may move the row to the other card or leave it here.
  const [mounts, setMounts] = useState<ReadonlyMap<string, number>>(new Map());
  return (
    <table className="bud-wiz-table">
      <thead>
        <tr>
          <th scope="col">{t("planning.budget.wizard.limits.col.category")}</th>
          <th scope="col" className="bud-ready-amount">
            {t("planning.budget.wizard.limits.col.limit")}
          </th>
          <th scope="col">
            <span className="ws-visually-hidden">{t("categories.more")}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {list.map((c) => {
          const category = tree.groups.flatMap((g) => g.categories).find((x) => x.id === c.id);
          return (
            <tr key={c.id} data-category={c.id}>
              <th scope="row" aria-label={c.name}>
                <span className="bud-name">{c.name}</span>
                {c.average ? (
                  <span className="ws-muted bud-ready-average">
                    {t("planning.budget.ready.average", { amount: money(c.average) })}
                  </span>
                ) : null}
              </th>
              <td className="bud-ready-amount">
                <AmountField
                  key={mounts.get(c.id) ?? 0}
                  label={t("planning.budget.wizard.limits.of", { category: c.name })}
                  labelHidden
                  currency={currency}
                  value={limits.get(c.id) ?? null}
                  onChange={(v, problem) => onLimit(c.id, v, problem !== null)}
                />
              </td>
              <td className="bud-menu">
                {category ? (
                  <RowMenu
                    category={category}
                    actions={actions}
                    onChanged={() => {
                      setMounts((old) => new Map(old).set(c.id, (old.get(c.id) ?? 0) + 1));
                      onChanged(c.id);
                    }}
                    removeFromBudget={() => onRemove(c.id)}
                  />
                ) : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * The summary: every figure is the server's; while it is on its way or failed, or an amount on the page does not parse
 * (the server was asked with the stored one), no figure stays.
 */
function Summary({
  alloc,
  invalid,
  withRest,
  start,
  blocked,
  busy,
  error,
  onSubmit,
  onOtherWay,
  startOver,
  money,
}: {
  alloc: AllocationState;
  invalid: boolean;
  /** The card «Решта» is on the page: its limits are the gap between «Не розподілено» and «Можна витратити». */
  withRest: boolean;
  start: Start | null;
  blocked: string | null;
  busy: boolean;
  error: ReactNode;
  onSubmit: () => void;
  onOtherWay: () => void;
  startOver: ReactNode;
  money: (m: Money) => string;
}) {
  const { t, locale } = useI18n();
  const a = invalid || alloc.pending || alloc.failed ? null : alloc.allocation;
  const b = a?.balance ?? null;
  const taken = b
    ? ([
        ["recurring", b.recurringOutsideLimits],
        ["debts", b.debtMinimums],
        ["goals", b.goalContributions],
      ] as const)
    : [];
  const terms = a
    ? [
        { id: "income", value: a.incomePlan, minus: false },
        { id: "limits", value: a.limits, minus: true },
        ...taken
          .filter(([, value]) => !new Decimal(value.amount).isZero())
          .map(([id, value]) => ({ id, value, minus: true })),
      ]
    : [];
  // Whole units, unless a figure has cents: then all show them, so the rows add up to the result (DS-04 FR 2).
  const cents = [...terms.map((x) => x.value), ...(b ? [b.amount] : [])].some(
    (m) => !new Decimal(m.amount).isInteger(),
  );
  const show = (m: Money, minus = false) =>
    formatMoney(locale, minus && !new Decimal(m.amount).isZero() ? `-${m.amount}` : m.amount, m.currency, {
      digits: cents ? 2 : 0,
    });
  return (
    <section
      className="ws-card bud-ready-summary"
      data-tone="raised"
      aria-label={t("planning.budget.ready.summary")}
    >
      <div role="status">
        {a ? (
          <>
            <dl className="bud-ready-terms">
              {terms.map((x) => (
                <div key={x.id}>
                  <dt>{t(`planning.budget.ready.term.${x.id}` as MessageKey)}</dt>
                  <dd>{show(x.value, x.minus)}</dd>
                </div>
              ))}
              {b ? (
                <div className="bud-ready-result ws-total-line" data-kind={b.kind}>
                  <dt>{t(`planning.budget.ready.${b.kind === "deficit" ? "short" : "unallocated"}`)}</dt>
                  <dd>{show(b.amount)}</dd>
                </div>
              ) : null}
            </dl>
            {b?.kind === "deficit" ? (
              <p className="ws-muted">{t("planning.budget.ready.short.hint")}</p>
            ) : null}
            <SpendableLine
              spendable={a.spendable}
              hint={withRest ? t("planning.budget.ready.spendable.hint") : null}
              money={money}
            />
          </>
        ) : invalid ? (
          <p className="ws-muted">{t("planning.budget.ready.invalid")}</p>
        ) : alloc.failed ? null : (
          <p className="ws-muted">{t("planning.budget.ready.calculating")}</p>
        )}
      </div>
      {alloc.failed ? (
        <div className="bud-ready-failed">
          <p role="alert" className="bud-wiz-error">
            {t("planning.budget.ready.failed")}
          </p>
          <Button label={t("planning.budget.ready.retry")} onClick={alloc.retry} />
        </div>
      ) : null}
      {start ? (
        <p className="ws-muted">
          {t("planning.budget.ready.from", {
            date: `${Number(start.from.slice(8, 10))} ${genitive(t, start.from.slice(0, 7))}`,
          })}
        </p>
      ) : null}
      {error}
      <Button
        variant="primary"
        onClick={onSubmit}
        loading={busy}
        reasonSide="before"
        {...(blocked !== null ? { disabled: true as const, disabledReason: blocked } : {})}
        label={t("planning.budget.ready.start")}
      />
      <Button variant="quiet" onClick={onOtherWay} label={t("planning.budget.ready.other")} />
      {startOver}
    </section>
  );
}
