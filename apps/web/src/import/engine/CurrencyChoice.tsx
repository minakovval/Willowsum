import { useI18n } from "@willowsum/i18n";
import { ChoiceCard, ChoiceGroup } from "@willowsum/ui";
import { readingOf } from "../accountCurrencyApi.ts";
import type { AccountRow } from "../accountsApi.ts";
import { currencyLabel, currencyOptions, currencyReason } from "./currencyChoices.ts";
import { Required } from "./Required.tsx";
import "./card.css";

/** IMP-08@main-flows FR 22 (approved screen «new-currency»): the account's currency, asked on its card. */
export function CurrencyChoice(props: {
  name: string;
  row: AccountRow;
  value: string | null;
  /** The question in words over the cards; false — the step's title asks it. */
  heading: boolean;
  onPick: (currency: string) => void;
  /** «Інша…»: the search among all currencies. */
  onOther: () => void;
}) {
  const { name, row, value } = props;
  const { t, locale } = useI18n();
  const reason = currencyReason(t, row, value);
  const unnamed = readingOf(row)?.currencyBasis === "unknown" && !row.currencyHints?.length;
  return (
    <div className="imp-card-field">
      {props.heading ? (
        <p>
          <strong>{t("importAccounts.cur.question")}</strong>
          <Required />
        </p>
      ) : null}
      {unnamed ? (
        <p className="imp-note">
          {t("importAccounts.cur.unnamed")}
          {row.purchaseCurrencies?.length ? ` ${t("importAccounts.cur.unnamed.bought")}` : ""}
        </p>
      ) : null}
      <div className="imp-card-currencies">
        <ChoiceGroup
          mode="select"
          label={t("importAccounts.cur.question.label", { name })}
          value={value}
          onChange={(v) => {
            if (v) props.onPick(v);
          }}
        >
          {currencyOptions(t, locale, row).map((o) => (
            <ChoiceCard key={o.code} value={o.code}>
              <span className="imp-card-option">
                <strong>{currencyLabel(t, locale, o.code)}</strong>
                {o.note ? <span className="imp-note">{o.note}</span> : null}
              </span>
            </ChoiceCard>
          ))}
        </ChoiceGroup>
        {/* Outside the group: the arrows choose a currency and never open the search. */}
        <ChoiceCard onChoose={props.onOther} aria-label={t("importAccounts.cur.other.label", { name })}>
          <span className="imp-card-option">
            <strong>{t("importAccounts.cur.other")}</strong>
            <span className="imp-note">{t("importAccounts.cur.other.note")}</span>
          </span>
        </ChoiceCard>
      </div>
      {reason ? <p className="imp-note">{reason}</p> : null}
    </div>
  );
}
