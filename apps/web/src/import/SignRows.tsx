import { formatDate, formatNumber, useI18n } from "@willowsum/i18n";
import { ErrorState, Skeleton } from "@willowsum/ui";
import { money } from "./leaveOut.tsx";
import { useFileRows } from "./useFileRows.ts";

/** How many of the rows the sign question asks about are listed; the rest are counted. */
const SHOWN = 5;

/**
 * IMP-08@main-flows AC9: the rows whose sign is not confirmed, each with its date, name and amount as read, so that
 * «Залишити як у файлі» or «Перевернути знак» is answered about something seen.
 */
export function SignRows({
  batchId,
  fileId,
  sample,
  asked,
}: {
  batchId: string;
  fileId: string;
  /** The rows of the question, the first page of them; `fileRow` differs from `row` in the wide format. */
  sample: readonly { row: number; fileRow: number | null }[];
  asked: number;
}) {
  const { t, locale } = useI18n();
  const wanted = sample.slice(0, SHOWN);
  const { values, failed, loading, retry } = useFileRows(
    batchId,
    fileId,
    wanted.map((r) => r.row),
  );
  if (wanted.length === 0) return null;
  const num = (n: number) => formatNumber(locale, String(n));
  if (failed) return <ErrorState placement="block" text={t("importQ.sign.failed")} onRetry={retry} />;
  if (loading) return <Skeleton variant="row" lines={wanted.length} />;
  return (
    <>
      <ul className="imp-cur-examples" aria-label={t("importQ.sign.list")}>
        {wanted.map(({ row, fileRow }) => {
          const v = values.get(row);
          const leg = v?.legs[0];
          const currency = leg?.currency ?? v?.currency;
          const name = v?.counterparty ?? v?.description;
          return (
            <li key={row}>
              <span>
                {t("importQ.typed.row", { row: num(fileRow ?? row) })}
                {v?.date ? <> · {formatDate(locale, v.date)}</> : null}
                {name ? (
                  <>
                    {" · "}
                    <bdi>{name}</bdi>
                  </>
                ) : null}
              </span>
              <span className="imp-cur-amounts">
                {leg
                  ? currency
                    ? money(locale, leg.amount, currency)
                    : formatNumber(locale, leg.amount, { keepZeros: true })
                  : ""}
              </span>
            </li>
          );
        })}
      </ul>
      {asked > wanted.length ? (
        <p className="imp-note">{t("importQ.sign.more", { count: num(asked - wanted.length) })}</p>
      ) : null}
    </>
  );
}
