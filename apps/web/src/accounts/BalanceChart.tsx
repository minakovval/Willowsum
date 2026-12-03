import { useI18n } from "@willowsum/i18n";
import { currencyPlaces, Delta, IconButton, LineChart, percentChange, PeriodSwitch } from "@willowsum/ui";
import { useAccountBalanceHistory, type BalanceHistory, type BalanceRange } from "./card.ts";

/** The chart's height on the card (canvas PocMoneyAccount: 150 px under the balance). */
const HEIGHT = 150;

/**
 * GRID-02@PoC FR 16, AC9 (CHT-01 FR 12): the tools of the balance chart beside the card's heading — the shared period
 * switch «1М · 3М · 1Р · Усе» and the view button, shown inactive with the tooltip «Вигляд: Графік»: the balance chart
 * has only its default view (owner's decision 2026-11-04).
 */
export function BalanceChartTools({
  range,
  onRange,
}: {
  range: BalanceRange;
  onRange: (range: BalanceRange) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="acard-chart-tools">
      <PeriodSwitch value={range} onChange={onRange} showChangeLabel={false} />
      <IconButton icon="trend" label={t("accountCard.chart.view")} aria-disabled />
    </div>
  );
}

/**
 * GRID-02@PoC FR 16: the balance line of the chosen period from `GET /v1/accounts/{id}/balance-history`, one chart per
 * currency of the account (no conversion), each under its change «▲ 1 260,00 € · 32,0 % за 3 місяці» that names the
 * period. The block has its own loading, empty and error states; its failure keeps the rest of the card. The parent keys
 * it by the period, so another period starts in «loading».
 */
export function BalanceChart({ accountId, range }: { accountId: string; range: BalanceRange }) {
  const { t } = useI18n();
  const { state, retry } = useAccountBalanceHistory(accountId, range);
  const period = t(`chart.period.change.${range}`);
  const label = (currency: string) => t("accountCard.chart.label", { currency, period });
  if (state.kind !== "ready")
    return (
      <LineChart
        label={t("accountCard.balance.title")}
        series={[]}
        currency="EUR"
        height={HEIGHT}
        legend={false}
        loading={state.kind === "loading"}
        {...(state.kind === "loading"
          ? {}
          : {
              error: {
                onRetry: retry,
                ...(state.kind === "error" && state.supportId ? { code: state.supportId } : {}),
              },
            })}
      />
    );
  const lines = state.data.currencies.filter((c) => c.points.length > 0);
  if (lines.length === 0)
    return (
      <LineChart
        label={t("accountCard.balance.title")}
        series={[]}
        currency="EUR"
        height={HEIGHT}
        legend={false}
      />
    );
  return (
    <div className="acard-charts">
      {lines.map((c) => (
        <div key={c.currency} className="acard-chart" data-currency={c.currency}>
          <p className="acard-change">
            <Change line={c} /> <span className="ws-muted">{period}</span>
          </p>
          <LineChart
            label={label(c.currency)}
            series={[
              {
                id: c.currency,
                name: t("accountCard.balance.title"),
                points: c.points.map((p) => ({ date: p.date, value: p.balance.amount })),
              },
            ]}
            currency={c.currency}
            height={HEIGHT}
            legend={false}
          />
        </div>
      ))}
    </div>
  );
}

/** The change of the period with the currency's digits, and in percent of the first point when that is not zero. */
function Change({ line }: { line: BalanceHistory["currencies"][number] }) {
  const first = line.points[0]?.balance.amount;
  const last = line.points.at(-1)?.balance.amount;
  const percent = first !== undefined && last !== undefined ? percentChange(last, first) : null;
  return (
    <Delta
      amount={{
        value: line.change.amount,
        currency: line.currency,
        digits: currencyPlaces(line.currency),
      }}
      {...(percent === null ? {} : { percent })}
    />
  );
}
