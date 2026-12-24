import { useEffect, useRef, useState } from "react";
import { formatDate, formatNumber, useI18n } from "@willowsum/i18n";
import { Disclosure, Pagination, Table, type TableRow } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { money } from "./leaveOut.tsx";
import { reasonOf } from "./questionsModel.ts";
import { loadFileRows, type FileRow, type ReviewRow } from "./reviewApi.ts";
import { bounded } from "./useReviewStep.ts";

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
}: {
  batchId: string;
  fileId: string;
  file: string;
  rows: readonly ReviewRow[];
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<25 | 50 | 100>(50);
  const [round, setRound] = useState(0);
  const [read, setRead] = useState<{ values: ReadonlyMap<number, FileRow>; all: boolean; failed: boolean }>({
    values: new Map(),
    all: false,
    failed: false,
  });
  const values = useRef(new Map<number, FileRow>());
  const next = useRef<string | null>(null);
  const done = useRef(false);

  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(page, pages);
  const shown = open ? rows.slice((at - 1) * size, at * size) : rows.slice(0, FIRST);
  const wanted = shown.map((r) => r.row).join(",");

  useEffect(() => {
    let live = true;
    void (async () => {
      const want = wanted.split(",").map(Number);
      while (!done.current && !want.every((n) => values.current.has(n))) {
        const o = await bounded(loadFileRows(api, batchId, fileId, next.current));
        if (!live) return;
        if (!o.ok) {
          setRead({ values: new Map(values.current), all: false, failed: true });
          return;
        }
        for (const r of o.data.items) values.current.set(r.row, r);
        next.current = o.data.nextCursor;
        done.current = o.data.nextCursor === null;
      }
      setRead({ values: new Map(values.current), all: done.current, failed: false });
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, fileId, wanted, round]);

  const loading = !read.all && !shown.every((r) => read.values.has(r.row));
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
  // One known reason for all the rows stands in the question's title; the column would only repeat it.
  const several = new Set(rows.map(reasonOf)).size > 1 || rows.some((r) => reasonOf(r) === "unknown");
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
        reason: <span className="imp-q-errors-wrap">{t(`importQ.errors.reason.${reasonOf(r)}`)}</span>,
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
          state={read.failed ? "error" : loading ? "loading" : "ready"}
          error={{
            onRetry: () => {
              setRead((x) => ({ ...x, failed: false }));
              setRound((n) => n + 1);
            },
          }}
          columns={[
            { key: "row", label: t("importQ.errors.row"), width: "10%" },
            { key: "date", label: t("importQ.compare.date"), width: "17%" },
            { key: "text", label: t("importQ.compare.text"), width: several ? "28%" : "53%" },
            { key: "amount", label: t("importQ.compare.amount"), type: "amount", width: "20%" },
            ...(several ? [{ key: "reason", label: t("importQ.errors.why"), width: "25%" } as const] : []),
          ]}
          rows={table}
        />
      </div>
      {open && rows.length > 50 ? (
        <Pagination
          page={at}
          pageSize={size}
          recordCount={rows.length}
          loading={loading}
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
