import { useEffect, useId, useRef, useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Button, ErrorState, Skeleton } from "@willowsum/ui";
import { useAuthApi } from "../../auth/api.ts";
import { columnName } from "../OriginalPane.tsx";
import { loadOriginal, ORIGINAL_PAGE_ROWS, type OriginalPage } from "../originalApi.ts";
import type { Reading } from "./readingApi.ts";
import { alignedCells, askedColumns, isSum, tableOfRow, visibleColumns, type Shown } from "./rowColumns.ts";
import "./card.css";

/**
 * ENG-08@engine FR 2: one row of the file under the file's own column names, the cells as the file prints them. Where
 * the reading is not at hand or does not prove whose the cells are, the cells stand in one line, with no names.
 */
export function FileRow(props: {
  batchId: string;
  fileId: string;
  row: number;
  reading?: Reading | null;
  /** The card's fields the row stands for (`CardField.key`): their columns are marked. */
  asked?: readonly string[];
}) {
  const { batchId, fileId, row, reading = null } = props;
  const { t } = useI18n();
  const api = useAuthApi();
  const table = reading ? tableOfRow(reading, row) : null;
  /** Undefined while the file is read; null — the page has no such row, and the card stands without it. */
  const [loaded, setLoaded] = useState<OriginalPage["rows"] | "failed" | null | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    const read = async (): Promise<OriginalPage["rows"] | "failed" | null> => {
      const page = Math.ceil(row / ORIGINAL_PAGE_ROWS);
      const o = await loadOriginal(api, batchId, fileId, page);
      if (!o.ok) return "failed";
      if (!o.data.rows.some((r) => r.row === row)) return null;
      let rows = o.data.rows;
      const headerPage = o.data.headerRow ? Math.ceil(o.data.headerRow / ORIGINAL_PAGE_ROWS) : page;
      if (headerPage !== page) {
        const first = await loadOriginal(api, batchId, fileId, headerPage);
        if (first.ok) rows = [...first.data.rows, ...rows];
      }
      return rows;
    };
    void read().then(
      (x) => live && setLoaded(x),
      () => live && setLoaded("failed"),
    );
    return () => {
      live = false;
    };
  }, [api, batchId, fileId, row, attempt]);

  if (loaded === undefined) return <Skeleton variant="block" height={72} />;
  const retry = () => {
    setLoaded(undefined);
    setAttempt(attempt + 1);
  };
  if (loaded === "failed")
    return <ErrorState role="alert" text={t("importCard.fileRow.failed")} onRetry={retry} />;
  if (!loaded) return null;
  const aligned = table ? alignedCells(table.columns, loaded, row) : null;
  if (!table || !aligned)
    return (
      <p className="imp-note">
        {t("importCard.inFile")}{" "}
        {loaded
          .find((r) => r.row === row)!
          .cells.filter((c) => c.trim() !== "")
          .map((c, i) => (
            <span key={i}>
              {i > 0 ? " · " : null}
              <bdi>{c}</bdi>
            </span>
          ))}
      </p>
    );
  const marked = askedColumns(reading!, table.firstRecord, props.asked ?? []);
  return <RowTable row={row} shown={visibleColumns(table.columns, aligned, marked)} marked={marked} />;
}

function RowTable(props: {
  row: number;
  shown: ReturnType<typeof visibleColumns>;
  marked: ReadonlySet<number>;
}) {
  const { row, shown, marked } = props;
  const { t, locale } = useI18n();
  const [whole, setWhole] = useState(false);
  const captionId = useId();
  const scroll = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  // A table wider than the card scrolls, and then the keyboard reaches it.
  useEffect(() => {
    const box = scroll.current!;
    setWide(box.scrollWidth > box.clientWidth);
  }, [whole, shown]);
  const hidden = shown.all.length - shown.few.length;
  // Of whole numbers uk and en answer only with the forms that have a key.
  const form = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en-GB").select(hidden);
  const cls = (c: Shown) =>
    [marked.has(c.column) ? "imp-filerow-asked" : "", isSum(c) ? "imp-filerow-sum" : ""].join(" ").trim() ||
    undefined;
  const columns = whole ? shown.all : shown.few;
  return (
    <div className="imp-filerow">
      <div
        ref={scroll}
        className="ws-dtable-frame imp-filerow-scroll"
        {...(wide && { tabIndex: 0, role: "region", "aria-labelledby": captionId })}
      >
        <table>
          <caption id={captionId} className="ws-visually-hidden">
            {t("importCard.fileRow.caption", { row })}
          </caption>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.column} scope="col" className={cls(c)}>
                  <bdi>{c.header || `${columnName(c.column)} · ${t("importCard.columns.noHeader")}`}</bdi>
                  {marked.has(c.column) ? (
                    <span className="ws-visually-hidden"> ({t("importCard.fileRow.asked")})</span>
                  ) : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              {columns.map((c) => (
                <td key={c.column} className={cls(c)}>
                  <bdi>{c.cell}</bdi>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      {hidden > 0 ? (
        <div className="imp-filerow-more">
          <Button
            variant="quiet"
            size="sm"
            label={t(whole ? "importCard.fileRow.hide" : "importCard.fileRow.show")}
            expanded={whole}
            describedBy={captionId}
            onClick={() => setWhole(!whole)}
          />
          {whole ? null : (
            <span className="imp-note">
              {t(`importCard.fileRow.more.${form}` as MessageKey, { count: hidden })}
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}
