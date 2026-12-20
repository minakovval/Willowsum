import { useState } from "react";
import { useT } from "@willowsum/i18n";
import { AmountField, DateField, FilterDateRange } from "@willowsum/ui";

const TODAY = "2026-12-20";

/**
 * CMP-02@ds FR 7, AC 18 in the gallery, design v2 only (v1 screenshots stay as they are): the date on the left and the
 * calendar on the right — a set date, a long label, and «Від»–«До» of the filter «Період».
 */
export function DateFieldV2Demo() {
  const t = useT();
  const [date, setDate] = useState("2026-12-17");
  const [range, setRange] = useState({ from: "2026-12-01", to: TODAY });
  return (
    <div className="gallery-select" data-case="date-v2">
      <p className="ws-muted">{t("gallery.dateV2.intro")}</p>
      <div className="gallery-select__grid">
        <DateField label={t("gallery.date.label")} value={date} onChange={setDate} today={TODAY} />
        <DateField
          label={t("gallery.dateV2.longLabel")}
          value={TODAY}
          onChange={() => undefined}
          today={TODAY}
        />
        <FilterDateRange
          fromLabel={t("gallery.dateV2.from")}
          toLabel={t("gallery.dateV2.to")}
          from={range.from}
          to={range.to}
          today={TODAY}
          onChange={setRange}
        />
      </div>
    </div>
  );
}

/**
 * CMP-02@ds FR 3, AC 16 in the gallery, design v2 only: the amount field whose currency can be changed — the zone «€ ˅»
 * apart from the number, the list «Останні» and «Усі валюти…»; a long amount beside it.
 */
export function AmountCurrencyDemo() {
  const t = useT();
  const [currency, setCurrency] = useState("EUR");
  const [value, setValue] = useState<string | null>("120.50");
  const choice = { recent: ["EUR", "USD", "UAH"], onChange: setCurrency, onAll: () => undefined };
  return (
    <div className="gallery-select" data-case="amount-currency">
      <p className="ws-muted">{t("gallery.amountCurrency.intro")}</p>
      <div className="gallery-select__grid">
        <AmountField
          label={t("gallery.field.amount")}
          currency={currency}
          value={value}
          onChange={(v, problem) => {
            if (problem === null) setValue(v);
          }}
          currencyChoice={choice}
        />
        <AmountField
          label={t("gallery.amountCurrency.longLabel")}
          currency="UAH"
          value="123456789012.34"
          currencyChoice={{ ...choice, onChange: () => undefined }}
        />
      </div>
    </div>
  );
}
