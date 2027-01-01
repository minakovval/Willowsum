import { useMemo } from "react";
import { formatNumber, useI18n, type Locale } from "@willowsum/i18n";
import { DataList, Icon } from "@willowsum/ui";
import { useListView } from "../lists/useListView.ts";
import { DEBTS } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import type { Debt, DebtInReporting, MoneyValue } from "./api.ts";
import { formatAmount, formatMonth, laterMonth } from "./format.ts";
import { debtFields, debtRecord } from "./debtsListModel.tsx";
import { isCard } from "./model.ts";
import { Disclaimer, lacksTerms, MissingTerms, noDateKey, tabPath } from "./parts.tsx";

/**
 * S-143 «Борги» (BUD-19@PoC FR 1, FR 2, FR 3, FR 10, FR 11): the summary, a note for each debt that does not
 * decrease, and the table of debts with the terms from «Гроші», the payoff month of the base calculation and
 * «Погашено». Each row has «›» «Відкрити рахунок» to the account's settings, where the rate and the payment
 * change (AC9).
 */
export function DebtsList({ debts, inReporting }: { debts: readonly Debt[]; inReporting?: DebtInReporting }) {
  const { t } = useI18n();
  // FLW-44@PoC FR 1: a credit card has no interest, so it never «не зменшується».
  const stuck = debts.filter((d) => d.kind !== "credit-card" && d.base?.status === "not-decreasing");
  return (
    <>
      <Summary debts={debts} inReporting={inReporting} />
      {stuck.map((d) => (
        <div key={d.accountId} className="debts-warning" role="note">
          <Icon name="warning" size={20} />
          <p>{t("debts.warning", { name: d.name })}</p>
          <a className="ws-button" href={hrefFor(tabPath("plan"))}>
            {t("debts.warning.action")}
          </a>
        </div>
      ))}
      <DebtsTable debts={debts} />
      <Disclaimer />
    </>
  );
}

/** DAT-01@accounts FR 1: the debts are drawn by the shared `DataList` (cards or table, filters, saved views, columns). */
function DebtsTable({ debts }: { debts: readonly Debt[] }) {
  const { t, locale } = useI18n();
  const fields = useMemo(() => debtFields(t), [t]);
  const view = useListView("liabilities", fields);
  const records = useMemo(
    () => debts.map((d) => debtRecord(t, locale, d, <PayoffCell debt={d} />)),
    [debts, t, locale],
  );
  return (
    <div className="debts-list ws-list-card">
      <DataList
        label={t(DEBTS.label)}
        fields={fields}
        records={records}
        state={view.state}
        onState={view.setState}
        dropped={view.dropped}
        savedViews={view.savedViews}
        empty={{ title: t("debts.empty.title"), text: t("debts.empty.body") }}
      />
    </div>
  );
}

/** FLW-44@PoC FR 1: a credit card without «Гасити щомісяця: …» has no end date, only the hint to enter the amount. */
function PayoffCell({ debt }: { debt: Debt }) {
  const { t } = useI18n();
  return debt.kind === "credit-card" && debt.cardMonthlyAmount === null ? (
    <a className="debts-badge debts-badge--muted" href={hrefFor(tabPath("plan"))}>
      {t("debts.card.amountHint")}
    </a>
  ) : (
    <Payoff debt={debt} />
  );
}

/** FR 2, FR 3, AC4, AC5: the payoff month, or why there is none. */
function Payoff({ debt }: { debt: Debt }) {
  const { t, locale } = useI18n();
  const base = debt.base;
  if (debt.termsMissing || base === null)
    return <span className="debts-badge debts-badge--muted">{t("debts.termsMissing.badge")}</span>;
  if (base.status === "not-decreasing")
    return <span className="debts-badge debts-badge--warning">{t("debts.notDecreasing.badge")}</span>;
  if (base.status === "over-limit")
    return <span className="debts-badge debts-badge--warning">{t("debts.overLimit.badge")}</span>;
  return (
    <span className="debts-stack">
      <span>{base.payoffMonth ? formatMonth(locale, base.payoffMonth) : "—"}</span>
      {debt.note === "variable-rate" ? (
        <span className="ws-muted debts-small debts-rate-note-inline">{t("status.i.variableRate")}</span>
      ) : null}
      <span className="ws-muted debts-small">
        {t("debts.payoffIn", { months: formatNumber(locale, String(base.months ?? 0)) })}
      </span>
    </span>
  );
}

/**
 * The number of debts, «Без боргів» and the sums «Загальний борг» and «Платежі на місяць» in the reporting currency
 * (FR 9, EC4): converted by the server at today's rate; no sum is made in the browser. A debt without a rate is left
 * out with «Курс недоступний».
 */
function Summary({
  debts,
  inReporting,
}: {
  debts: readonly Debt[];
  inReporting: DebtInReporting | undefined;
}) {
  const { t, locale } = useI18n();
  let lastMonth: string | null = null;
  let maxMonths = 0;
  const except: string[] = [];
  for (const d of debts) {
    if (d.base?.status === "paid" && d.base.payoffMonth !== null) {
      lastMonth = laterMonth(lastMonth, d.base.payoffMonth);
      maxMonths = Math.max(maxMonths, d.base.months ?? 0);
    } else except.push(d.name);
  }
  const debtFreeHint = [
    lastMonth === null ? null : t("debts.payoffIn", { months: formatNumber(locale, String(maxMonths)) }),
    except.length > 0 && lastMonth !== null ? t("debts.summary.except", { names: except.join(", ") }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // FR 2: «Платежі на місяць» does not count a debt whose payment is not given.
  const unpaid = debts
    .filter((d) => (isCard(d) ? d.cardMonthlyAmount : d.monthlyPayment) === null)
    .map((d) => d.name);
  return (
    <section className="ws-card debts-summary" aria-label={t("debts.summary.label")}>
      <dl>
        <div>
          <dt>{t("debts.summary.debts")}</dt>
          <dd className="debts-figure">{formatNumber(locale, String(debts.length))}</dd>
        </div>
        <div>
          <dt>{t("debts.summary.debtFree")}</dt>
          <dd className="debts-figure">
            {lastMonth === null ? t(noDateKey(debts)) : formatMonth(locale, lastMonth, "long")}
          </dd>
          {debtFreeHint ? <dd className="ws-muted debts-small">{debtFreeHint}</dd> : null}
        </div>
        {inReporting ? (
          <>
            <div>
              <dt>{t("debts.summary.total")}</dt>
              <dd className="debts-figure">{totalText(locale, inReporting.debt)}</dd>
            </div>
            <div>
              <dt>{t("debts.summary.payments")}</dt>
              <dd className="debts-figure">{totalText(locale, inReporting.monthlyPayments)}</dd>
              {inReporting.monthlyPayments && unpaid.length > 0 ? (
                <dd className="ws-muted debts-small">
                  {t("debts.summary.except", { names: unpaid.join(", ") })}
                </dd>
              ) : null}
            </div>
            {inReporting.approximate || inReporting.unavailableCount > 0 ? (
              <div className="debts-summary-note">
                <dd className="ws-muted debts-small">
                  {[
                    inReporting.approximate ? t("debts.summary.approximate") : null,
                    inReporting.unavailableCount > 0
                      ? t("debts.summary.rateUnavailable", { count: String(inReporting.unavailableCount) })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </dd>
              </div>
            ) : null}
          </>
        ) : null}
        {debts.some(lacksTerms) ? (
          <div className="debts-summary-note">
            <dd>
              <MissingTerms debts={debts} />
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

const totalText = (locale: Locale, m: MoneyValue | null): string =>
  m === null ? "—" : formatAmount(locale, m.amount, m.currency);
