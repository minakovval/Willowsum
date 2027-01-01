import { useCallback, useId, useRef, useState } from "react";
import {
  currencySymbolOf,
  formatMoneyWhole,
  formatNumber,
  useI18n,
  type Locale,
  type MessageKey,
  type Translate,
} from "@willowsum/i18n";
import {
  displayAmount,
  Disclosure,
  IconButton,
  Popover,
  StatusMark,
  TruncatedText,
  useTooltip,
} from "@willowsum/ui";
import { accountSettingsPath, DEBTS_PLAN_PATH } from "../../routing/routes.ts";
import { hrefFor } from "../../routing/useHashPath.ts";
import { NO_VALUE, PlanCellInput } from "./PlanCellInput.tsx";
import type { Money, PlanCell, PlanRow, PlanSection, PlanView, RowLabel } from "./model.ts";

const mm = (period: string): string => period.slice(5, 7);

/** The month in the words of the catalogue («Листопад»): lower case inside a sentence in Ukrainian (as S-289). */
export const monthWord = (t: Translate, locale: string, period: string): string => {
  const name = t(`planning.budget.month.${mm(period)}` as MessageKey);
  return locale === "uk" ? name.toLocaleLowerCase("uk-UA") : name;
};

export function labelText(t: Translate, label: RowLabel): string {
  switch (label.kind) {
    case "name":
      return label.name;
    case "savings":
      return t("planning.plan.row.savings");
    case "debtMinimum":
      return t("planning.plan.row.debtMinimum", { name: label.name });
    case "debtExtra":
      return t("planning.plan.row.debtExtra", { name: label.name });
  }
}

/** A debt's payment row: the debt's name on the first line, the kind of the payment under it. */
const debtPayment = (label: RowLabel): label is Extract<RowLabel, { kind: "debtMinimum" | "debtExtra" }> =>
  label.kind === "debtMinimum" || label.kind === "debtExtra";

/** «За поточним курсом: 1 UAH = 0,02 EUR (17.11.2026)» — the rates the sums with «≈» are converted at. */
/** The rates of the section's own rows only (row 231 review): «Надходження» does not name a rate only «Витрати» use. */
function rateHint(t: Translate, locale: Locale, view: PlanView, section: PlanSection): string {
  const used = new Set(section.items.flatMap((i) => (i.type === "row" ? [i.row.currency] : [])));
  const rates = view.rates.flatMap((r) =>
    !used.has(r.currency) || r.rate === null || r.date === null
      ? []
      : t("planning.plan.approx.rate", {
          currency: r.currency,
          rate: formatNumber(locale, r.rate),
          budget: view.currency,
          date: r.date.split("-").reverse().join("."),
        }),
  );
  return t("planning.plan.approx.title", { rates: rates.join("; ") });
}

export type CommitHandler = (row: PlanRow, cell: PlanCell, text: string) => void;

/**
 * BUD-17@PoC FR 1, FR 2, FR 7 (S-126): the grid «рядки × 12 місяців». Sections fold (the button of the section's
 * name); a cell is edited in place; the sums and «Не розподілено» are the server's, shown as they come. The grid is one
 * table that scrolls sideways inside its card, with the name of the row held in place — there is no card layout for
 * narrow screens (FR 7, П-25).
 */
export function PlanTable({
  view,
  pending,
  onCommit,
}: {
  view: PlanView;
  /** The texts being saved by cell, `kind:lineId:period`. */
  pending: Readonly<Record<string, string>>;
  onCommit: CommitHandler;
}) {
  const { t, locale } = useI18n();
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const base = useId();
  // DS-04@PoC FR 2 (board ScreenBudget № 13): the plan shows whole units, the sums are the server's exact ones.
  const text = (m: Money | null) => (m === null ? NO_VALUE : displayAmount(locale, m.amount, 0).text);
  const toggle = (id: string) =>
    setFolded((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="plan-scroll" role="region" aria-label={t("planning.plan.table")} tabIndex={0}>
      <table className="plan-table ws-sticky-head">
        <thead>
          <tr>
            <th scope="col" className="plan-name">
              {/* Guide 5.3: the cells have no sign of their own; this cell stays in view while the grid scrolls. */}
              {t("planning.plan.col.row", { currency: currencySymbolOf(locale, view.currency) })}
            </th>
            {view.months.map((m) => (
              <th
                key={m.period}
                scope="col"
                data-mode={m.mode}
                aria-label={`${t(`planning.budget.month.${mm(m.period)}` as MessageKey)} ${m.period.slice(0, 4)}`}
              >
                {t("planning.plan.col.month", {
                  month: t(`planning.plan.month.${mm(m.period)}` as MessageKey),
                  year: m.period.slice(2, 4),
                })}
              </th>
            ))}
          </tr>
        </thead>
        {view.sections.map((s) => (
          <SectionRows
            key={s.id}
            section={s}
            view={view}
            id={`${base}-${s.id}`}
            folded={folded.has(s.id)}
            onToggle={() => toggle(s.id)}
            text={text}
            pending={pending}
            onCommit={onCommit}
          />
        ))}
        <tfoot>
          <tr className="plan-unallocated">
            <th scope="row" className="plan-name">
              <span className="plan-label">{t("planning.plan.row.unallocated")}</span>
              <span className="plan-hint">{t("planning.plan.row.unallocatedHint")}</span>
            </th>
            {view.unallocated.map((u, i) => (
              <td key={view.months[i]?.period ?? i}>
                {u === null ? (
                  NO_VALUE
                ) : u.kind === "deficit" ? (
                  <StatusMark
                    id="v.deficit"
                    params={{ amount: formatMoneyWhole(locale, u.amount.amount, u.amount.currency) }}
                  />
                ) : (
                  text(u.amount)
                )}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function SectionRows({
  section,
  view,
  id,
  folded,
  onToggle,
  text,
  pending,
  onCommit,
}: {
  section: PlanSection;
  view: PlanView;
  id: string;
  folded: boolean;
  onToggle: () => void;
  text: (m: Money | null) => string;
  pending: Readonly<Record<string, string>>;
  onCommit: CommitHandler;
}) {
  const { t, locale } = useI18n();
  const name = t(`planning.plan.section.${section.id}` as MessageKey);
  const hint = section.approximate ? rateHint(t, locale, view, section) : undefined;
  return (
    <tbody id={id} data-section={section.id}>
      <tr className="plan-section">
        <th scope="row" className="plan-name">
          <Disclosure className="plan-fold" open={!folded} controls={id} controlsInDom onToggle={onToggle}>
            {name}
          </Disclosure>
          {hint !== undefined ? <ApproxMark hint={hint} /> : null}
        </th>
        {view.months.map((m, i) => {
          const total = section.totals[i] ?? null;
          // BUD-17 business rules: a sum with a row of another currency is at today's rate — «≈» by the section's
          // name (a month's column has no room for it), the hint on the sum and the sign names the rate.
          return <SumCell key={m.period} text={text(total)} hint={total === null ? undefined : hint} />;
        })}
      </tr>
      {section.items.map((item) =>
        item.type === "group" ? (
          <tr key={`g-${item.id}`} className="plan-group" hidden={folded}>
            <th scope="rowgroup" colSpan={view.months.length + 1} className="plan-name">
              {item.name}
            </th>
          </tr>
        ) : (
          <tr key={item.row.id} className="plan-row" hidden={folded} data-row={item.row.id}>
            <th scope="row" className="plan-name">
              <div className="plan-namebox">
                <TruncatedText
                  className="plan-label"
                  text={debtPayment(item.row.label) ? item.row.label.name : labelText(t, item.row.label)}
                />
                {item.row.currency !== view.currency ? (
                  <span className="plan-currency">{item.row.currency}</span>
                ) : null}
                {item.row.locked ? <PlanLock row={item.row} /> : null}
              </div>
              {debtPayment(item.row.label) ? (
                <span className="plan-hint">{t(`planning.plan.row.${item.row.label.kind}Kind`)}</span>
              ) : null}
            </th>
            {item.row.cells.map((cell) => {
              const key = cell.edit ? `${cell.edit.kind}:${cell.edit.lineId ?? ""}:${cell.period}` : "";
              return (
                <td key={cell.period}>
                  <PlanCellInput
                    amount={cell.amount}
                    currency={item.row.currency}
                    label={t("planning.plan.cell", {
                      row: labelText(t, item.row.label),
                      month: monthWord(t, locale, cell.period),
                    })}
                    pending={cell.edit ? pending[key] : undefined}
                    onCommit={cell.edit ? (value) => onCommit(item.row, cell, value) : undefined}
                  />
                </td>
              );
            })}
          </tr>
        ),
      )}
    </tbody>
  );
}

/** «≈» by a section's name: the one Tab stop of the hint that names the rates; the sums show it on hover. */
function ApproxMark({ hint }: { hint: string }) {
  const { t } = useI18n();
  const { triggerProps, tooltip } = useTooltip(hint);
  return (
    <>
      <span
        {...triggerProps}
        // The name is the hint itself: a description would read it twice.
        aria-describedby={undefined}
        className="plan-approx"
        aria-label={hint}
        role="img"
        tabIndex={0}
      >
        {t("planning.plan.approx.mark")}
      </span>
      {tooltip}
    </>
  );
}

function SumCell({ text, hint }: { text: string; hint: string | undefined }) {
  const { triggerProps, tooltip } = useTooltip(hint ?? "", hint !== undefined);
  return (
    <td {...triggerProps}>
      {text}
      {tooltip}
    </td>
  );
}

/**
 * BUD-17 business rules: the lock of a debt row explains itself — a button (touch and keyboard, not hover only) that
 * opens where the amount comes from and a link to the settings where it is changed.
 */
function PlanLock({ row }: { row: PlanRow }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  // The popover takes the focus to a field or a button; here the only control is the link.
  const focusLink = useCallback((el: HTMLAnchorElement | null) => el?.focus(), []);
  if (row.accountId === undefined || row.label.kind === "name" || row.label.kind === "savings") return null;
  const { kind, name } = row.label;
  return (
    <span className="ws-popover-host plan-lock">
      <IconButton
        ref={button}
        compact
        icon="lock"
        label={t("planning.plan.locked")}
        tooltip={open ? false : undefined}
        expanded={open}
        onClick={() => setOpen((v) => !v)}
      />
      <Popover open={open} onClose={close} anchor={button} align="start" label={labelText(t, row.label)}>
        <p>{t(kind === "debtMinimum" ? "planning.plan.locked.minimum" : "planning.plan.locked.extra")}</p>
        <a
          ref={focusLink}
          href={hrefFor(kind === "debtExtra" ? DEBTS_PLAN_PATH : accountSettingsPath(row.accountId))}
        >
          {t(kind === "debtExtra" ? "planning.plan.locked.openPlan" : "accountSettings.open.named", { name })}
        </a>
      </Popover>
    </span>
  );
}
