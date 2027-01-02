import { formatMoney, speakMoney, useI18n, type MessageKey } from "@willowsum/i18n";
import { Button, Skeleton } from "@willowsum/ui";
import { usePairTotal, type TotalPart } from "./pairs.ts";

const TOTAL_LABELS = {
  all: "pairs.total.label",
  out: "pairs.total.out",
  in: "pairs.total.in",
} as const satisfies Readonly<Record<string, MessageKey>>;

/**
 * «Загальна сума» of the open part (FR 34), one line under the switch; «Односторонні» — money out and money in. An empty
 * part has no line; a failed total says so here and leaves the list as it is.
 */
export function TotalLine({ part, list }: { part: TotalPart; list: Parameters<typeof usePairTotal>[1] }) {
  const { t, locale } = useI18n();
  const { state, reload } = usePairTotal(part, list);
  if (state.kind === "loading")
    return (
      <div className="pairs-total">
        <Skeleton variant="text" lines={1} />
      </div>
    );
  if (state.kind !== "ready")
    return (
      <div className="pairs-total">
        <p className="pairs-error" role="alert">
          {t("pairs.total.error")}
          {state.kind === "error" && state.supportId
            ? ` ${t("state.error.code", { code: state.supportId })}`
            : ""}
        </p>
        <Button label={t("state.error.retry")} variant="quiet" onClick={reload} />
      </div>
    );
  if (state.data.directions.every((s) => s.count === 0)) return null;
  return (
    <dl className="pairs-total">
      {state.data.directions.map((s) => (
        <div key={s.direction} className="pairs-total-sum">
          <dt>{t(TOTAL_LABELS[s.direction])}</dt>
          <dd>
            {s.amount ? (
              <span
                className="pairs-total-amount ws-tabular"
                aria-label={speakMoney(locale, s.amount.amount, s.amount.currency)}
              >
                {formatMoney(locale, s.amount.amount, s.amount.currency)}
              </span>
            ) : (
              <span className="pairs-total-amount">—</span>
            )}
            {s.approximate ? <span className="ws-muted">{t("pairs.total.approximate")}</span> : null}
            {s.withoutRateCount > 0 ? (
              <span className="ws-muted">{t("pairs.total.withoutRate", { count: s.withoutRateCount })}</span>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
