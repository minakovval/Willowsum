import {
  formatDate,
  formatDateRange,
  formatMoney,
  formatNumber,
  useI18n,
  type MessageKey,
} from "@willowsum/i18n";
import { Button } from "@willowsum/ui";
import type { AccountSummary } from "./accountSkip.ts";
import { pluralForm } from "./accountsModel.ts";
import { currencyLabel } from "./engine/currencyChoices.ts";

interface Props {
  readonly account: AccountSummary;
  /** The step «Рахунки», which «Змінити» opens. */
  readonly href: string;
  /** Everything is clear: the operations are one row of the card; else they stay with the questions. */
  readonly operations?: { readonly shown: boolean; readonly onToggle: () => void };
}

/**
 * IMP-08@main-flows FR 6, FR 8, FR 12 (owner, 2026-12-30): what a skipped «Рахунки» would have shown, on «Перевірка» —
 * the new account with «Змінити», so that no account is made unseen, and its balance in the words of the step (the
 * person types none). It says only what the server said: the balances agree only after its check.
 */
export function AccountSummaryCard({ account, href, operations }: Props) {
  const { t, locale } = useI18n();
  const { figure, currency, period, rowCount } = account;
  const count =
    rowCount === null
      ? null
      : t(`importAccounts.cur.operations.${pluralForm(locale, rowCount)}` as MessageKey, {
          count: formatNumber(locale, String(rowCount)),
        });
  const days = period ? formatDateRange(locale, period.from, period.to) : null;
  const change = (label: MessageKey) => (
    <Button variant="quiet" label={t("importSkip.change")} ariaLabel={t(label)} href={href} />
  );
  return (
    <ul className="ws-card imp-skip">
      <li>
        <div>
          <b>{t("importSkip.account", { name: `\u2068${account.name}\u2069` })}</b>
          <span className="imp-note">
            {t(account.accountsExist ? "importSkip.why.other" : "importSkip.why.empty", {
              currency: currencyLabel(t, locale, currency),
            })}
          </span>
        </div>
        {change("importSkip.change.account")}
      </li>
      <li>
        <div>
          <b>
            {figure
              ? t("importAccounts.balance.file", {
                  amount: formatMoney(locale, figure.amount, figure.currency),
                  date: formatDate(locale, figure.date),
                })
              : t("importAccounts.balance.computed")}
          </b>
          <span className="imp-note">
            {t(
              figure
                ? "importAccounts.balance.file.text"
                : account.balanceAbsent
                  ? "importAccounts.balance.computed.absent"
                  : "importAccounts.balance.computed.text",
            )}
          </span>
        </div>
      </li>
      {operations && (count || days) ? (
        <li>
          <div>
            <b>{[count, days].filter(Boolean).join(", ")}</b>
            {account.balancesAgree ? <span className="imp-note">{t("importSkip.agree")}</span> : null}
          </div>
          <Button
            variant="quiet"
            label={t(operations.shown ? "importSkip.hide" : "importSkip.show")}
            onClick={operations.onToggle}
          />
        </li>
      ) : null}
    </ul>
  );
}
