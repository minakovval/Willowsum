import { formatLocaleOf, formatMoney, useI18n } from "@willowsum/i18n";
import { Button, Icon } from "@willowsum/ui";
import type { AccountDetail } from "./card.ts";
import { money } from "./format.ts";

/** «2 листопада» (uk), «2 November» (en): the day without the year. */
function day(locale: string, isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)),
  );
}

/** The magnitude of an exact decimal string: the sign is shown on its own line, the mark says «на N». */
function unsigned(amount: string): string {
  return amount.trim().replace(/^[+-]/, "");
}

/**
 * IMP-17@PoC FR 4 (the card part of AC3; canvas PocMoneyAccountMismatch, the banner under the header): a statement was
 * applied without updating the balance and the balance on its end still differs from it. One mark per currency the
 * API (`currencies[].statement`) reports; none when no statement balance was kept or the balances agree now. The
 * difference is the server's exact amount, shown with the space's formatting; «Оновити залишок» opens the S-055a
 * dialog with the statement's closing balance in the field. The mark has no close button: only a next statement
 * with a successful check (or the person's update) ends it.
 */
export function StatementMarks({
  account,
  onUpdate,
}: {
  account: AccountDetail;
  onUpdate: (currency: string) => void;
}) {
  const { t, locale } = useI18n();
  const marks = account.currencies.flatMap((c) =>
    c.statement ? [{ currency: c.currency, st: c.statement }] : [],
  );
  if (marks.length === 0) return null;
  return (
    <div className="acard-statement-list">
      {marks.map(({ currency, st }) => {
        const titleId = `statement-${account.id}-${currency}`;
        const difference = money(locale, { amount: unsigned(st.difference.amount), currency });
        return (
          <div key={currency} className="acard-statement" role="status" aria-labelledby={titleId}>
            <span className="acard-statement-icon" aria-hidden="true">
              <Icon name="warning" size={20} />
            </span>
            <span className="acard-statement-text">
              <b id={titleId}>{t("accountCard.statement.title", { amount: difference })}</b>
              <span className="ws-muted">
                {t("accountCard.statement.detail", {
                  statement: money(locale, st.balance),
                  date: day(formatLocaleOf(locale), st.on),
                  difference: formatMoney(locale, st.difference.amount, currency, { signed: true }),
                })}
              </span>
            </span>
            <Button label={t("accountCard.statement.action")} onClick={() => onUpdate(currency)} />
          </div>
        );
      })}
    </div>
  );
}
