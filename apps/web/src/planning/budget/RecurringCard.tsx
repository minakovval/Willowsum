import { useCallback } from "react";
import { formatMoney, useI18n } from "@willowsum/i18n";
import { Icon, Skeleton, StatusMark, Tooltip } from "@willowsum/ui";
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
  const figure =
    expected !== null && expected.categories.length === 0 ? null : (
      <dl className="bud-figures">
        <div>
          <dt>{t("planning.budget.recurring.expected")}</dt>
          <dd>
            {expected === null
              ? t("planning.budget.recurring.unknown")
              : formatMoney(locale, expected.total.amount, expected.total.currency)}
          </dd>
        </div>
      </dl>
    );
  return (
    <section className="bud-card" aria-labelledby="bud-recurring-title">
      <div className="bud-card-head">
        <h2 id="bud-recurring-title" className="ws-text-heading-3 bud-card-title">
          {title}
        </h2>
        <Tooltip text={open}>
          <a className="ws-icon-button" href={hrefFor(RECURRING.path)} aria-label={open}>
            <Icon name="chevron-right" size={20} />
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
            <button type="button" className="ws-button" onClick={reload}>
              {t("planning.budget.error.retry")}
            </button>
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
        <Charges items={items} />
      )}
    </section>
  );
}

function Charges({ items }: { items: readonly MonthCharge[] }) {
  const { t, locale } = useI18n();
  const { settled, charges } = paidOf(items);
  return (
    <>
      <p className="ws-muted bud-recurring-summary">
        {t("planning.budget.recurring.paidOf", { paid: settled, total: charges })}
      </p>
      <ul className="bud-recurring-list" aria-label={t("planning.budget.recurring.list")}>
        {items.map((c) => (
          <li key={`${c.paymentId ?? c.accountId ?? ""}-${c.dueOn}-${c.name}`}>
            <span className="bud-recurring-date">{shortDate(locale, c.dueOn)}</span>
            <span className="bud-recurring-name">{c.name}</span>
            <span className="bud-recurring-amount">
              {expectedText(t, locale, c.expectedAmount, c.type, c.variable)}
            </span>
            <span className="bud-recurring-status">
              <StatusMark {...chargeMark(locale, c.type, c)} />
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
