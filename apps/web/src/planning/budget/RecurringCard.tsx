import { formatMoney, useI18n } from "@willowsum/i18n";
import { Icon, Tooltip } from "@willowsum/ui";
import { RECURRING } from "../../routing/routes.ts";
import { hrefFor } from "../../routing/useHashPath.ts";
import type { BudgetView } from "./model.ts";

/**
 * DS-01@PoC FR 22, AC14 (wave 3, row 19): the card «Регулярні платежі» of «Бюджет» (S-121, board PocPlanBudget). The
 * way to the page is the quiet «›» on the right of the heading with the tooltip «Відкрити «Регулярні платежі»», never
 * a text link in the body. The body is what the budget API gives for the month (BUD-02 FR 16 `expectedPayments`):
 * the regular payments expected in it, «—» when they are not known. The list of the month's payments with their
 * status (BUD-02 FR 9) needs data the budget API does not return yet.
 */
export function RecurringCard({ view }: { view: BudgetView }) {
  const { t, locale } = useI18n();
  const title = t(RECURRING.label);
  const open = t("planning.budget.recurring.open");
  const expected = view.period.expectedPayments ?? null;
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
      {expected !== null && expected.categories.length === 0 ? (
        <p className="ws-muted">{t("planning.budget.recurring.none")}</p>
      ) : (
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
      )}
    </section>
  );
}
