import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { formatMoneyWhole, useI18n } from "@willowsum/i18n";
import { Button, Icon, Skeleton, StatusMark, Tooltip, useDesign } from "@willowsum/ui";
import type { MessageKey } from "@willowsum/i18n";
import { failureOf } from "../../auth/failure.ts";
import { useLoad } from "../../recurring/data.ts";
import { expectedText, shortDate } from "../../recurring/format.ts";
import { chargeMark } from "../../recurring/status.tsx";
import { RECURRING } from "../../routing/routes.ts";
import { hrefFor } from "../../routing/useHashPath.ts";
import type { BudgetView } from "./model.ts";
import { loadRecurringMonth, paidOf, type MonthCharge } from "./recurringMonth.ts";

/**
 * DS-01@PoC FR 22, AC14 (wave 3, row 19) and BUD-02@PoC FR 9 (wave 4, row 26; #1046 item 2): the card «Регулярні
 * платежі» of «Бюджет» (S-121, board PocPlanBudget). The way to the page is the quiet «›» on the right of the heading,
 * never a text link in the body. The body is the month's payments with their status (`GET /v1/recurring/months/{month}`),
 * under the budget's «Очікувані платежі» figure (BUD-02 FR 16, «—» when not known). States: loading (skeleton), error
 * (with «Спробувати ще раз»), empty («Цього місяця регулярних платежів немає»), `items: null` (no history for the month).
 *
 * In design v2 (BUD-02 FR 9) a payment is «назва — сума» with «дата · статус» in one line under it (a paid one only the
 * status, which has the date), unpaid charges first. Three rows are shown; «Ще N …» expands the card in place (at most
 * `MAX_ROWS`, then «Усі платежі»). The figure is the card's bottom line, «Ще сплатити».
 */
export function RecurringCard({ view }: { view: BudgetView }) {
  const { t, locale } = useI18n();
  const title = t(RECURRING.label);
  const open = t("planning.budget.recurring.open");
  const expected = view.period.expectedPayments ?? null;
  const month = view.period.period;
  const load = useCallback(
    (api: Parameters<typeof loadRecurringMonth>[0]) => loadRecurringMonth(api, month),
    [month],
  );
  const { result, reload } = useLoad(load);
  const items = result.state === "ready" ? result.data.items : null;
  const [design, designRef] = useDesign();
  const v2 = design === "v2";
  const known = expected === null || expected.categories.length > 0;
  const sum =
    expected === null
      ? t("planning.budget.recurring.unknown")
      : formatMoneyWhole(locale, expected.total.amount, expected.total.currency);
  const figure =
    !v2 && known ? (
      <dl className="bud-figures">
        <div>
          <dt>{t("planning.budget.recurring.expected")}</dt>
          <dd>{sum}</dd>
        </div>
      </dl>
    ) : null;
  return (
    <section ref={designRef} className="bud-card" aria-labelledby="bud-recurring-title">
      <div className="bud-card-head">
        <h2 id="bud-recurring-title" className="ws-text-heading-3 bud-card-title">
          {title}
        </h2>
        <Tooltip text={open}>
          <a className="ws-icon-button" href={hrefFor(RECURRING.path)} aria-label={open}>
            <Icon name="chevron-right" size={16} />
          </a>
        </Tooltip>
      </div>
      {figure}
      {result.state === "loading" ? (
        <Skeleton variant="text" lines={3} />
      ) : result.state === "error" ? (
        <div role="alert" className="bud-recurring-error">
          <p>
            <Icon name="close" size={16} /> {t("planning.budget.recurring.error.title")}
          </p>
          <p className="ws-muted">{t(failureOf(result.failure).key)}</p>
          <p>
            <Button label={t("planning.budget.error.retry")} onClick={reload} />
          </p>
          {failureOf(result.failure).code ? (
            <p className="ws-muted">
              {t("planning.budget.error.code", { code: failureOf(result.failure).code! })}
            </p>
          ) : null}
        </div>
      ) : items === null ? (
        <p className="ws-muted">{t("planning.budget.recurring.noHistory")}</p>
      ) : items.length === 0 ? (
        <p className="ws-muted">{t("planning.budget.recurring.none")}</p>
      ) : (
        <Charges items={items} v2={v2} />
      )}
      {v2 && known ? (
        <p className="bud-income-total bud-card-total">
          <span>{t("planning.budget.recurring.left")}</span>
          <strong>{sum}</strong>
        </p>
      ) : null}
    </section>
  );
}

/** The rows of the closed card and the most rows of the expanded one (BUD-02 FR 9). */
const ROWS = 3;
const MAX_ROWS = 8;

const unpaid = (c: MonthCharge) => c.status === "expected" || c.status === "overdue";
const paid = (c: MonthCharge) => c.status === "paid" || c.status === "paid-late";

/**
 * While the card is expanded the other cards of its row keep the height the row had (`height`, px): the grid holds
 * it and `budget.css` gives it to them where the cards stand side by side.
 */
function useRowHeight(list: { current: HTMLElement | null }, height: number | null) {
  useLayoutEffect(() => {
    const grid = list.current?.closest<HTMLElement>(".plan-grid");
    if (height === null || !grid) return;
    grid.dataset["budCards"] = "expanded";
    grid.style.setProperty("--bud-cards-height", `${height}px`);
    return () => {
      delete grid.dataset["budCards"];
      grid.style.removeProperty("--bud-cards-height");
    };
  }, [list, height]);
}

function Charges({ items, v2 }: { items: readonly MonthCharge[]; v2: boolean }) {
  const { t, locale } = useI18n();
  const list = useRef<HTMLUListElement>(null);
  // The height of the row before the card expanded; `null` while it is closed.
  const [rowHeight, setRowHeight] = useState<number | null>(null);
  useRowHeight(list, rowHeight);
  const expanded = rowHeight !== null;
  const { settled, charges } = paidOf(items);
  const ordered = v2 ? [...items.filter(unpaid), ...items.filter((c) => !unpaid(c))] : items;
  const shown = v2 ? ordered.slice(0, expanded ? MAX_ROWS : ROWS) : ordered;
  const rest = items.length - ROWS;
  const toggle = (e: MouseEvent<HTMLElement>) => {
    const region = e.currentTarget.closest<HTMLElement>(".plan-region");
    setRowHeight(expanded ? null : (region?.offsetHeight ?? 0));
  };
  return (
    <>
      <p className="ws-muted bud-recurring-summary">
        {t("planning.budget.recurring.paidOf", { paid: settled, total: charges })}
      </p>
      <ul ref={list} className="bud-recurring-list" aria-label={t("planning.budget.recurring.list")}>
        {shown.map((c) => {
          const date = <span className="bud-recurring-date">{shortDate(locale, c.dueOn)}</span>;
          const name = <span className="bud-recurring-name">{c.name}</span>;
          const amount = (
            <span className="bud-recurring-amount">
              {expectedText(t, locale, c.expectedAmount, c.type, c.variable, true)}
            </span>
          );
          const status = (
            <span className="bud-recurring-status">
              <StatusMark {...chargeMark(locale, c.type, c)} />
            </span>
          );
          return (
            <li key={`${c.paymentId ?? c.accountId ?? ""}-${c.dueOn}-${c.name}`}>
              {v2 ? (
                <>
                  {name}
                  {amount}
                  <span className="bud-recurring-meta">
                    {paid(c) ? null : date}
                    {status}
                  </span>
                </>
              ) : (
                <>
                  {date}
                  {name}
                  {amount}
                  {status}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {v2 && expanded && items.length > MAX_ROWS ? (
        <a className="bud-recurring-more" href={hrefFor(RECURRING.path)}>
          {t("planning.budget.recurring.all")}
        </a>
      ) : null}
      {v2 && rest > 0 ? (
        <Button
          variant="quiet"
          size="sm"
          className="bud-recurring-more"
          expanded={expanded}
          label={
            expanded
              ? t("planning.budget.recurring.collapse")
              : t(
                  `planning.budget.recurring.more.${new Intl.PluralRules(locale).select(rest)}` as MessageKey,
                  {
                    count: String(rest),
                  },
                )
          }
          onClick={toggle}
        />
      ) : null}
    </>
  );
}
