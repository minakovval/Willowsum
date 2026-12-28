import { useCallback } from "react";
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
 * In design v2 (DS-01 «щільність карток») a payment is «назва — сума» with «дата · статус» in one line under it, and at
 * most `ROWS` rows are shown: beyond that the first `ROWS - 1` and «Ще N …», which opens the page.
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
              : formatMoneyWhole(locale, expected.total.amount, expected.total.currency)}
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
        <Charges items={items} />
      )}
    </section>
  );
}

/** As the card «Дохід» beside it (`INCOME_ROWS`). */
const ROWS = 6;

function Charges({ items }: { items: readonly MonthCharge[] }) {
  const { t, locale } = useI18n();
  const [design, designRef] = useDesign();
  const v2 = design === "v2";
  const { settled, charges } = paidOf(items);
  const shown = v2 && items.length > ROWS ? items.slice(0, ROWS - 1) : items;
  const rest = items.length - shown.length;
  return (
    <>
      <p className="ws-muted bud-recurring-summary">
        {t("planning.budget.recurring.paidOf", { paid: settled, total: charges })}
      </p>
      <ul ref={designRef} className="bud-recurring-list" aria-label={t("planning.budget.recurring.list")}>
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
                    {date}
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
      {rest > 0 ? (
        <a className="bud-recurring-more" href={hrefFor(RECURRING.path)}>
          {t(`planning.budget.recurring.more.${new Intl.PluralRules(locale).select(rest)}` as MessageKey, {
            count: String(rest),
          })}
        </a>
      ) : null}
    </>
  );
}
