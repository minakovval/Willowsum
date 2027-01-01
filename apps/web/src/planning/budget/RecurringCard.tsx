import { useCallback, useState } from "react";
import { Decimal } from "@willowsum/domain-kernel";
import { formatMoneyWhole, useI18n } from "@willowsum/i18n";
import { Button, Skeleton, StatusMark, useDesign, ErrorState } from "@willowsum/ui";
import type { MessageKey } from "@willowsum/i18n";
import { loadError } from "../../states/loadError.ts";
import { CardLink } from "../CardLink.tsx";
import { useLoad } from "../../recurring/data.ts";
import { expectedText, shortDate } from "../../recurring/format.ts";
import { chargeMark } from "../../recurring/status.tsx";
import { RECURRING } from "../../routing/routes.ts";
import { hrefFor } from "../../routing/useHashPath.ts";
import type { BudgetView, Money } from "./model.ts";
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
 * `MAX_ROWS`, then «Усі платежі»). The card's bottom line is «Ще сплатити»: what of the month is not paid yet, loans'
 * monthly payments with it (`summary.unpaidRecurring`, BUD-03 FR 5; «—» when not known). A future month has no such
 * figure and nothing paid yet: it keeps the month's «Очікувані платежі».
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
  const amountText = (m: Money | null) =>
    m === null ? t("planning.budget.recurring.unknown") : formatMoneyWhole(locale, m.amount, m.currency);
  const known = expected === null || expected.categories.length > 0;
  const future = view.period.mode === "future";
  const left = future ? (expected?.total ?? null) : (view.period.summary?.unpaidRecurring ?? null);
  // A loan's payment is not in `expected`: something still to pay or a listed charge shows the line too.
  const showLeft = future
    ? known
    : known || left === null || new Decimal(left.amount).gt(0) || (items !== null && items.length > 0);
  const figure =
    !v2 && known ? (
      <dl className="bud-figures">
        <div>
          <dt>{t("planning.budget.recurring.expected")}</dt>
          <dd>{amountText(expected?.total ?? null)}</dd>
        </div>
      </dl>
    ) : null;
  return (
    <section ref={designRef} className="bud-card" aria-labelledby="bud-recurring-title">
      <div className="bud-card-head">
        <h2 id="bud-recurring-title" className="ws-text-heading-3 bud-card-title">
          {title}
        </h2>
        <CardLink href={hrefFor(RECURRING.path)} label={open} />
      </div>
      {figure}
      {result.state === "loading" ? (
        <Skeleton variant="text" lines={3} />
      ) : result.state === "error" ? (
        <ErrorState
          role="status"
          {...loadError(t, result.failure, "planning.budget.recurring.error.title")}
          onRetry={reload}
        />
      ) : items === null ? (
        <p className="ws-muted">{t("planning.budget.recurring.noHistory")}</p>
      ) : items.length === 0 ? (
        <p className="ws-muted">{t("planning.budget.recurring.none")}</p>
      ) : (
        <Charges items={items} v2={v2} />
      )}
      {v2 && showLeft ? (
        <p className="bud-income-total bud-card-total">
          <span>{t("planning.budget.recurring.left")}</span>
          <strong>{amountText(left)}</strong>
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

function Charges({ items, v2 }: { items: readonly MonthCharge[]; v2: boolean }) {
  const { t, locale } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const { settled, charges } = paidOf(items);
  const ordered = v2 ? [...items.filter(unpaid), ...items.filter((c) => !unpaid(c))] : items;
  const shown = v2 ? ordered.slice(0, expanded ? MAX_ROWS : ROWS) : ordered;
  const rest = items.length - ROWS;
  return (
    <>
      <p className="ws-muted bud-recurring-summary">
        {t("planning.budget.recurring.paidOf", { paid: settled, total: charges })}
      </p>
      <ul className="bud-recurring-list" aria-label={t("planning.budget.recurring.list")}>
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
          onClick={() => setExpanded((open) => !open)}
        />
      ) : null}
    </>
  );
}
