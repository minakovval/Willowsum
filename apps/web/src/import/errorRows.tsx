import { useState } from "react";
import { formatDate, formatNumber, useI18n } from "@willowsum/i18n";
import { Button, Disclosure, Pagination, Table, type TableRow } from "@willowsum/ui";
import { money } from "./leaveOut.tsx";
import { currencyConflict, reasonOf } from "./questionsModel.ts";
import type { FileRow, ReviewRow } from "./reviewApi.ts";
import { useFileRows } from "./useFileRows.ts";

/** The rows shown before the list is opened. */
const FIRST = 3;

/**
 * IMP-01@PoC FR 11: every row with an error of the question — its number in the file, date, text, amount and reason. The
 * values are read from the file's rows, a page at a time, only as far as the rows drawn; one page of rows is drawn, so
 * a file with thousands of errors stays usable.
 */
export function ErrorRows({
  batchId,
  fileId,
  file,
  rows,
  onType,
}: {
  batchId: string;
  fileId: string;
  file: string;
  rows: readonly ReviewRow[];
  /** IMP-05@main-flows FR 7: «Вписати» of a row. */
  onType: (row: ReviewRow) => void;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<25 | 50 | 100>(50);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(page, pages);
  const shown = open ? rows.slice((at - 1) * size, at * size) : rows.slice(0, FIRST);
  const read = useFileRows(
    batchId,
    fileId,
    shown.map((r) => r.row),
  );

  const amount = (r: ReviewRow, v: FileRow | undefined) => {
    const legs = v?.legs ?? [];
    if (legs.length === 0) return r.reading?.cell || "—";
    return legs
      .map((l) => {
        const currency = l.currency ?? v?.currency ?? null;
        return currency ? money(locale, l.amount, currency) : formatNumber(locale, l.amount);
      })
      .join(" · ");
  };
  // One known reason for all the rows stands in the question's title; the column would only repeat it. Two currencies
  // that disagree are named row by row.
  const several =
    new Set(rows.map(reasonOf)).size > 1 ||
    rows.some((r) => ["unknown", "currency-conflict"].includes(reasonOf(r)));
  const why = (r: ReviewRow) => {
    const conflict = reasonOf(r) === "currency-conflict" ? currencyConflict(r) : null;
    return conflict
      ? t("importQ.errors.currencyConflict", conflict)
      : t(`importQ.errors.reason.${reasonOf(r)}`);
  };
  const table: TableRow[] = shown.map((r) => {
    const v = read.values.get(r.row);
    const text = v?.counterparty ?? v?.description;
    return {
      id: String(r.row),
      cells: {
        row: formatNumber(locale, String(r.fileRow ?? r.row)),
        date: v?.date ? formatDate(locale, v.date) : "—",
        // Text from the file keeps its own direction.
        text: text ? <bdi className="imp-q-errors-wrap">{text}</bdi> : "—",
        amount: amount(r, v),
        // An element, not a string: the table cuts a string to one line, and the reason has to be read whole.
        reason: <span className="imp-q-errors-wrap">{why(r)}</span>,
        type: (
          <Button
            size="sm"
            label={t("importQ.type.action")}
            ariaLabel={t("importQ.type.of", { row: formatNumber(locale, String(r.fileRow ?? r.row)) })}
            onClick={() => onType(r)}
          />
        ),
      },
    };
  });

  return (
    <div className="imp-q-errors">
      <div
        className="imp-q-errors-scroll"
        // A scrolling box is reached and scrolled with the keyboard.
        {...(open ? { tabIndex: 0, role: "group", "aria-label": t("importQ.errors.list", { file }) } : {})}
      >
        <Table
          caption={t("importQ.errors.list", { file })}
          state={read.failed ? "error" : read.loading ? "loading" : "ready"}
          error={{ onRetry: read.retry }}
          columns={[
            { key: "row", label: t("importQ.errors.row"), width: "10%" },
            { key: "date", label: t("importQ.compare.date"), width: "15%" },
            { key: "text", label: t("importQ.compare.text"), width: several ? "22%" : "41%" },
            { key: "amount", label: t("importQ.compare.amount"), type: "amount", width: "18%" },
            ...(several ? [{ key: "reason", label: t("importQ.errors.why"), width: "22%" } as const] : []),
            { key: "type", label: t("importQ.type.column"), width: several ? "13%" : "16%" },
          ]}
          rows={table}
        />
      </div>
      {open && rows.length > 50 ? (
        <Pagination
          page={at}
          pageSize={size}
          recordCount={rows.length}
          loading={read.loading}
          onChange={(n) => {
            setPage(n.page);
            setSize(n.pageSize as 25 | 50 | 100);
          }}
        />
      ) : null}
      {rows.length > FIRST ? (
        <Disclosure variant="toggle" open={open} onToggle={setOpen}>
          {open
            ? t("importQ.errors.fewer")
            : t("importQ.errors.all", { count: formatNumber(locale, String(rows.length)) })}
        </Disclosure>
      ) : null}
    </div>
  );
}
