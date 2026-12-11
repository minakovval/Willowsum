import { formatDate, formatMoney, formatNumber, speakMoney, useI18n } from "@willowsum/i18n";
import type { Counterpart } from "./pairs.ts";
import "./pairs.css";

/** The rows of the choice of the other side of a transfer in «Змінити тип» (`TypeDialog`): the candidates the server gives. */
export function Difference({ c }: { c: Counterpart }) {
  const { t, locale } = useI18n();
  const d = c.difference;
  if (c.kind === "same-currency") {
    if (!d || /^[-+]?0*(\.0*)?$/.test(d.amount)) return null;
    return (
      <p className="pairs-fee" role="status">
        {t("pairs.manual.fee", { amount: formatMoney(locale, d.amount.replace(/^-/, ""), d.currency) })}
      </p>
    );
  }
  const loss = d?.amount.startsWith("-") ?? false;
  return (
    <div className="pairs-fee" role="status">
      {d && !/^[-+]?0*(\.0*)?$/.test(d.amount) ? (
        <p>
          {t(loss ? "pairs.difference.loss" : "pairs.difference.gain", {
            amount: formatMoney(locale, d.amount.replace(/^-/, ""), d.currency),
          })}
        </p>
      ) : null}
      <p className="ws-muted">
        {c.bankRate ? t("pairs.rate.bank", { rate: formatNumber(locale, c.bankRate) }) : null}
        {c.bankRate && c.rate ? " · " : null}
        {c.rate ? t("pairs.rate.reference", { rate: formatNumber(locale, c.rate.rate) }) : null}
      </p>
    </div>
  );
}

export function Candidate({
  c,
  name,
  checked,
  onChoose,
}: {
  c: Counterpart;
  name: string;
  checked: boolean;
  onChoose: () => void;
}) {
  const { t, locale } = useI18n();
  const text = [formatDate(locale, c.date), name, c.description ?? c.counterparty]
    .filter(Boolean)
    .join(" · ");
  return (
    <label className="pair-candidate">
      <input
        type="radio"
        name="pair-candidate"
        checked={checked}
        disabled={!c.markable}
        onChange={onChoose}
      />
      <span className="pair-candidate-text">
        <span>{text}</span>
        {!c.markable ? <span className="ws-muted">{t("pairs.manual.noRate")}</span> : null}
      </span>
      <span
        className="pair-candidate-amount ws-tabular"
        aria-label={speakMoney(locale, c.amount.amount, c.amount.currency, { signed: true })}
      >
        {formatMoney(locale, c.amount.amount, c.amount.currency, { signed: true })}
      </span>
    </label>
  );
}
