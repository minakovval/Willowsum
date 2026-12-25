import { useState } from "react";
import { formatDate, formatNumber, useI18n } from "@willowsum/i18n";
import { Badge, Banner, Button, ChangedValue, Disclosure } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { money } from "./leaveOut.tsx";
import { decide } from "./reviewApi.ts";
import type { TypedRow, TypedView } from "./typedFields.ts";
import { useFileRows } from "./useFileRows.ts";
import { bounded } from "./useReviewStep.ts";

/** The typed rows shown before the list is opened. */
const FIRST = 5;

/**
 * IMP-05@main-flows FR 7: the rows of one file typed by hand — each field as «прочитане → вписане», «Змінити» to change
 * it and «Повернути прочитане». A row whose error is gone leaves the error question and stays here.
 */
export function TypedRows({
  batchId,
  fileId,
  file,
  rows,
  recorded,
  onType,
  onReturned,
}: {
  batchId: string;
  fileId: string;
  file: string;
  rows: readonly TypedRow[];
  /** The rows that repeat an operation already recorded. */
  recorded: ReadonlySet<number>;
  onType: (row: number) => void;
  onReturned: (row: number) => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const shown = open ? rows : rows.slice(0, FIRST);
  // The currency and the name of a row are not among its typed fields.
  const read = useFileRows(
    batchId,
    fileId,
    shown.map((r) => r.row),
  );

  const back = async (row: number) => {
    setBusy(row);
    setFailed(false);
    const out = await bounded(decide(api, batchId, [{ kind: "row-fields", fileId, row, fields: null }]));
    setBusy(null);
    if (out.ok) onReturned(row);
    else setFailed(true);
  };

  const text = (row: TypedRow, f: TypedView, value: string | null) => {
    if (value === null || value === "") return t("importQ.typed.unread");
    if (f.field === "date") return formatDate(locale, value);
    if (f.field !== "amount" && f.field !== "fee") return value;
    const v = read.values.get(row.row);
    const own = row.fields.find((x) => x.field === "currency")?.value;
    const currency = own ?? v?.legs[0]?.currency ?? v?.currency;
    return currency ? money(locale, value, currency) : formatNumber(locale, value);
  };

  return (
    <section className="ws-card imp-q" aria-labelledby={`typed:${fileId}-h`}>
      <h3 id={`typed:${fileId}-h`} tabIndex={-1}>
        {t("importQ.typed.title", { count: formatNumber(locale, String(rows.length)) })}
      </h3>
      <p className="imp-q-text">
        <bdi>{file}</bdi>
      </p>
      {failed ? <Banner tone="error" title={t("importQ.typed.backError")} /> : null}
      <ul className="imp-typed" aria-label={t("importQ.typed.list", { file })}>
        {shown.map((r) => {
          const v = read.values.get(r.row);
          const name = v?.counterparty ?? v?.description;
          const number = formatNumber(locale, String(r.row));
          const code = r.fields.find((x) => x.field === "currency")?.value;
          return (
            <li key={r.row}>
              <div className="imp-typed-head">
                <b>{t("importQ.typed.row", { row: number })}</b>
                {name ? <bdi>{name}</bdi> : null}
                <Badge tone="info" label={t("importQ.typed.badge")} />
              </div>
              <dl>
                {r.fields.map((f) => (
                  <div key={f.field}>
                    <dt>{t(`importQ.typed.field.${f.field}`)}</dt>
                    <dd>
                      <ChangedValue
                        before={<bdi>{text(r, f, f.original)}</bdi>}
                        after={<bdi>{text(r, f, f.value)}</bdi>}
                      />
                    </dd>
                  </div>
                ))}
              </dl>
              {code ? (
                <p className="imp-note">{t("importQ.type.currency.note", { currency: code })}</p>
              ) : null}
              {recorded.has(r.row) ? <p className="imp-note">{t("importQ.type.recorded")}</p> : null}
              <div className="imp-q-foot">
                <Button
                  size="sm"
                  label={t("importQ.typed.change")}
                  ariaLabel={t("importQ.typed.change.of", { row: number })}
                  onClick={() => onType(r.row)}
                />
                <Button
                  size="sm"
                  variant="quiet"
                  label={t("importQ.typed.back")}
                  ariaLabel={t("importQ.typed.back.of", { row: number })}
                  loading={busy === r.row}
                  onClick={() => void back(r.row)}
                />
              </div>
            </li>
          );
        })}
      </ul>
      {rows.length > FIRST ? (
        <Disclosure variant="toggle" open={open} onToggle={setOpen}>
          {open
            ? t("importQ.errors.fewer")
            : t("importQ.typed.all", { count: formatNumber(locale, String(rows.length)) })}
        </Disclosure>
      ) : null}
    </section>
  );
}
