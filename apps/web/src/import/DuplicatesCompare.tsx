import { useEffect, useMemo, useState } from "react";
import { formatDate, formatMoney, useI18n } from "@willowsum/i18n";
import { Button, EmptyState, ErrorState, Segmented, Table, type TableRow } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { rowsText } from "./model.ts";
import {
  loadFileRows,
  loadReviewRows,
  loadTransaction,
  type Duplicate,
  type FileRow,
  type RecordedTx,
  type ReviewRow,
} from "./reviewApi.ts";
import { bounded } from "./useReviewStep.ts";

/** The pairs shown at once: the list is a check, not an editor, and a file may hold thousands of duplicates. */
const SHOWN = 100;
const FILE_PAGES = 30;

type Loaded =
  | { kind: "loading" }
  | { kind: "error"; at: string }
  | {
      kind: "ready";
      at: string;
      file: ReadonlyMap<number, FileRow>;
      /** IMP-05@main-flows FR 12: the amounts filled from another column, of the rows with none of their own. */
      filled: ReadonlyMap<number, NonNullable<ReviewRow["filled"]>>;
      tx: ReadonlyMap<string, RecordedTx>;
    };

/**
 * IMP-08@main-flows FR 12 (G16, board «ReviewDupes5», «Порівняти пари»): each duplicate beside the transaction it
 * matches — the file's row on the left, the record in the books on the right, a differing cell marked (CMP-26's
 * comparison variant). «Усі N» / «Сумнівні M» filter the pairs; the first {@link SHOWN} are drawn.
 */
export function DuplicatesCompare(props: {
  batchId: string;
  fileId: string;
  items: readonly Duplicate[];
  /** IMP-18@main-flows FR 3: the rows whose pair the apply returned as new — marked «Нова пара», with their own filter «Нові N». */
  fresh?: ReadonlySet<number>;
  onClose: () => void;
}) {
  const { batchId, fileId, items, onClose } = props;
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [pill, setPill] = useState<"all" | "doubtful" | "fresh">(
    props.fresh && props.fresh.size > 0 ? "fresh" : "all",
  );
  const [round, setRound] = useState(0);
  const [result, setData] = useState<Loaded>({ kind: "loading" });
  const pairs = useMemo(
    () => items.filter((d) => d.kind !== "repeat" && d.transactionIds.length > 0),
    [items],
  );
  const doubtful = pairs.filter((d) => d.kind === "possible-duplicate");
  const fresh = pairs.filter((d) => props.fresh?.has(d.row));
  const listed = pill === "fresh" ? fresh : pill === "doubtful" ? doubtful : pairs;
  const shown = listed.slice(0, SHOWN);

  const key = shown.map((d) => d.row).join(",");
  const at = `${key}|${round}`;
  // What was loaded for another set of pairs (or before «Повторити») is not shown: the table is loading again.
  const data: Loaded = result.kind !== "loading" && result.at === at ? result : { kind: "loading" };
  useEffect(() => {
    let live = true;
    void (async () => {
      const want = new Set(shown.map((d) => d.row));
      const file = new Map<number, FileRow>();
      let cursor: string | null = null;
      for (let page = 0; page < FILE_PAGES && file.size < want.size; page++) {
        const o: Awaited<ReturnType<typeof loadFileRows>> = await bounded(
          loadFileRows(api, batchId, fileId, cursor),
        );
        if (!o.ok) {
          if (live) setData({ kind: "error", at });
          return;
        }
        for (const r of o.data.items) if (want.has(r.row)) file.set(r.row, r);
        cursor = o.data.nextCursor;
        if (!cursor) break;
      }
      const empty = new Set([...file.values()].filter((r) => r.legs.length === 0).map((r) => r.row));
      const filled = new Map<number, NonNullable<ReviewRow["filled"]>>();
      let next: string | null = null;
      for (let page = 0; page < FILE_PAGES && filled.size < empty.size; page++) {
        const o: Awaited<ReturnType<typeof loadReviewRows>> = await bounded(
          loadReviewRows(api, batchId, fileId, undefined, next),
        );
        if (!o.ok) {
          // IMP-19 AC1: a large file lists no rows without a question — the amount stays «—», the pairs are shown.
          if (o.kind === "problem" && o.problem.code === "VALIDATION_FAILED") break;
          if (live) setData({ kind: "error", at });
          return;
        }
        for (const r of o.data.items) if (empty.has(r.row) && r.filled) filled.set(r.row, r.filled);
        next = o.data.nextCursor;
        // The rows come in order: past the last one with no amount there is nothing to find.
        if (!next || (o.data.items.at(-1)?.row ?? 0) >= Math.max(...empty)) break;
      }
      const ids = [...new Set(shown.map((d) => d.transactionIds[0]!))];
      const got = await Promise.all(ids.map((id) => bounded(loadTransaction(api, id))));
      if (!live) return;
      if (got.some((g) => !g.ok)) {
        setData({ kind: "error", at });
        return;
      }
      const tx = new Map<string, RecordedTx>();
      got.forEach((g, i) => g.ok && tx.set(ids[i]!, g.data));
      setData({ kind: "ready", at, file, filled, tx });
    })();
    return () => {
      live = false;
    };
    // `key` stands for the pairs shown; `api` and ids do not change by themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, batchId, fileId, key, round, at]);

  const money = (amount: string, currency: string | null) =>
    currency ? formatMoney(locale, amount, currency) : amount;
  const day = (iso: string | null) => (iso ? formatDate(locale, iso) : "—");

  const rows: TableRow[] =
    data.kind !== "ready"
      ? []
      : shown.flatMap((d) => {
          const f = data.file.get(d.row);
          const x = data.tx.get(d.transactionIds[0]!);
          if (!f || !x) return [];
          const leg = f.legs[0] ?? data.filled.get(d.row);
          const fileAmount = leg ? money(leg.amount, leg.currency ?? f.currency) : "—";
          const txAmount = money(x.amount.amount, x.amount.currency);
          const fileText = f.counterparty ?? f.description ?? "—";
          const txText = x.counterparty ?? x.description ?? "—";
          const marks: Record<string, "diff"> = {};
          if (f.date !== x.date) marks["fDate"] = marks["tDate"] = "diff";
          if (fileText !== txText) marks["fText"] = marks["tText"] = "diff";
          const currency = leg?.currency ?? f.currency;
          // The same number in another currency is another amount.
          if (leg?.amount !== x.amount.amount || (currency !== null && currency !== x.amount.currency))
            marks["fAmount"] = marks["tAmount"] = "diff";
          return [
            {
              id: String(d.row),
              label: t("importQ.compare.rowLabel", { row: d.row }),
              marks,
              cells: {
                row: String(d.row),
                fDate: day(f.date),
                fText: fileText,
                fAmount: fileAmount,
                tDate: day(x.date),
                tText: txText,
                tAmount: txAmount,
                kind: props.fresh?.has(d.row)
                  ? t("importQ.compare.freshMark")
                  : t(`importReview.duplicate.${d.kind}` as "importReview.duplicate.duplicate"),
              },
            },
          ];
        });

  return (
    <section className="imp-q-compare" aria-label={t("importQ.compare.title")}>
      <div className="imp-q-compare-head">
        <h3>{t("importQ.compare.title")}</h3>
        <Segmented
          legend={t("importQ.compare.filter")}
          value={pill}
          onChange={(v) => setPill(v === "doubtful" || v === "fresh" ? v : "all")}
          options={[
            ...(fresh.length > 0
              ? [{ value: "fresh", label: t("importQ.compare.fresh", { count: fresh.length }) }]
              : []),
            { value: "all", label: t("importQ.compare.all", { count: pairs.length }) },
            { value: "doubtful", label: t("importQ.compare.doubtful", { count: doubtful.length }) },
          ]}
        />
        <Button label={t("importQ.compare.close")} onClick={onClose} />
      </div>
      {data.kind === "error" ? (
        <ErrorState text={t("importQ.compare.error")} onRetry={() => setRound((n) => n + 1)} />
      ) : shown.length === 0 ? (
        <EmptyState icon="check" title={t("importQ.compare.empty")} text="" />
      ) : (
        <>
          <Table
            caption={t("importQ.compare.title")}
            state={data.kind === "loading" ? "loading" : "ready"}
            sides={[
              { id: "file", label: t("importQ.compare.file") },
              { id: "books", label: t("importQ.compare.books") },
            ]}
            columns={[
              { key: "row", label: t("importQ.compare.row"), width: "7%" },
              { key: "fDate", label: t("importQ.compare.date"), side: "file", width: "11%" },
              { key: "fText", label: t("importQ.compare.text"), side: "file", width: "20%" },
              {
                key: "fAmount",
                label: t("importQ.compare.amount"),
                side: "file",
                type: "amount",
                width: "12%",
              },
              { key: "tDate", label: t("importQ.compare.date"), side: "books", width: "11%" },
              { key: "tText", label: t("importQ.compare.text"), side: "books", width: "20%" },
              {
                key: "tAmount",
                label: t("importQ.compare.amount"),
                side: "books",
                type: "amount",
                width: "12%",
              },
              { key: "kind", label: t("importQ.compare.match"), width: "10%" },
            ]}
            rows={rows}
          />
          {listed.length > SHOWN ? (
            <p className="imp-note">{t("importQ.compare.first", { shown: rowsText(t, locale, SHOWN) })}</p>
          ) : null}
        </>
      )}
    </section>
  );
}
