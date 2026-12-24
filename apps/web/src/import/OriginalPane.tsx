import { useEffect, useId, useState } from "react";
import { Button, ChoiceCard, ChoiceGroup, EmptyState, ErrorState, IconButton, Skeleton } from "@willowsum/ui";
import { useI18n } from "@willowsum/i18n";
import { useAuthApi } from "../auth/api.ts";
import { loadOriginal, ORIGINAL_PAGE_ROWS, type OriginalPage } from "./originalApi.ts";
import { failureOf, type Failure } from "./useReviewStep.ts";

/** The scales of the pane in percent; it opens at 100 (IMP-08@PoC FR 4). */
const ZOOMS = [75, 100, 125, 150] as const;

type Part =
  | { readonly kind: "loading"; readonly key: string }
  | { readonly kind: "error"; readonly key: string; readonly failure: Failure }
  | { readonly kind: "ready"; readonly key: string; readonly data: OriginalPage };

/** A spreadsheet's column name: A, B, … Z, AA, AB. */
export function columnName(index: number): string {
  let n = index + 1;
  let name = "";
  while (n > 0) {
    const rest = (n - 1) % 26;
    name = String.fromCharCode(65 + rest) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/** The first row of the page with a cell that holds `value` (the characters are compared without case). */
export function markedRowOf(
  rows: readonly { row: number; cells: readonly string[] }[],
  value: string,
): number | null {
  const needle = value.trim().toLowerCase();
  if (needle === "") return null;
  return rows.find((r) => r.cells.some((c) => c.toLowerCase().includes(needle)))?.row ?? null;
}

/**
 * IMP-08@PoC FR 4, AC2, AC15 (S-171, canvas PocMoneyImport2): the original of the file beside the rows read — a table as
 * a grid like in a spreadsheet (column letters, row numbers) at 100 %, with the pages «1 / N», the scale and «Відкрити на
 * весь екран». `selected` is the row open on the right: its row in the original is marked and its page is shown; a row the
 * review lists (`known`) can be picked here, which opens it on the right. The cells are text, as the API sends them.
 */
export function OriginalPane(props: {
  batchId: string;
  fileId: string;
  selected?: number | null;
  known?: ReadonlySet<number>;
  onPick?: (row: number) => void;
  /**
   * DS-01@PoC FR 17, AC10: the characters of the account the file names (the last 4 of its IBAN or card). The first row
   * of the page that holds them is marked like the selected row, with its words for a screen reader.
   */
  mark?: string | null;
  /** IMP-05@main-flows FR 7: «Вписати» of any row below the header. */
  onType?: (row: number) => void;
}) {
  const { batchId, fileId, selected = null, known, onPick, mark = null, onType } = props;
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const titleId = useId();
  const [chosen, setChosen] = useState<{ fileId: string; page: number }>({ fileId, page: 1 });
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>(100);
  const [full, setFull] = useState(false);
  const [tries, setTries] = useState(0);
  const [part, setPart] = useState<Part>({ kind: "loading", key: "" });

  // A row chosen on the right brings its page (state adjusted while rendering, not in an effect).
  const [seen, setSeen] = useState<number | null>(null);
  if (selected !== seen) {
    setSeen(selected);
    if (selected !== null) setChosen({ fileId, page: Math.ceil(selected / ORIGINAL_PAGE_ROWS) });
  }
  const page = chosen.fileId === fileId ? chosen.page : 1;
  const key = `${batchId}/${fileId}/${page}/${tries}`;

  useEffect(() => {
    let alive = true;
    loadOriginal(api, batchId, fileId, page).then(
      (o) => {
        if (alive)
          setPart(
            o.ok ? { kind: "ready", key, data: o.data } : { kind: "error", key, failure: failureOf(o) },
          );
      },
      () => {
        if (alive)
          setPart({ kind: "error", key, failure: { code: null, supportId: undefined, network: true } });
      },
    );
    return () => {
      alive = false;
    };
  }, [api, batchId, fileId, page, key]);

  const data = part.kind === "ready" && part.key === key ? part.data : null;
  const pages = data?.pages ?? 1;
  const go = (next: number) => setChosen({ fileId, page: Math.min(Math.max(next, 1), pages) });
  const zoomAt = ZOOMS.indexOf(zoom);
  const number = (n: number) => new Intl.NumberFormat(locale).format(n);
  const marked = data && mark ? markedRowOf(data.rows, mark) : null;

  return (
    <section
      className="imp-orig"
      data-full={full || undefined}
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === "Escape" && full) setFull(false);
      }}
    >
      <header className="imp-orig-head">
        <h3 id={titleId} className="imp-panel-title">
          {t("importOriginal.title")}
        </h3>
        <span className="imp-spacer" />
        <div className="imp-orig-tools" role="group" aria-label={t("importOriginal.pages.label")}>
          <IconButton
            icon="chevron-left"
            label={t("importOriginal.prev")}
            aria-disabled={page <= 1}
            onClick={() => (page > 1 ? go(page - 1) : undefined)}
          />
          <span className="imp-orig-page" role="status">
            {t("importOriginal.page", { page: number(page), pages: number(pages) })}
          </span>
          <IconButton
            icon="chevron-right"
            label={t("importOriginal.next")}
            aria-disabled={page >= pages}
            onClick={() => (page < pages ? go(page + 1) : undefined)}
          />
        </div>
        <div className="imp-orig-tools" role="group" aria-label={t("importOriginal.zoom.label")}>
          <IconButton
            icon="minus"
            label={t("importOriginal.zoom.out")}
            aria-disabled={zoomAt <= 0}
            onClick={() => setZoom(ZOOMS[Math.max(zoomAt - 1, 0)]!)}
          />
          <span className="imp-orig-zoom">{t("importOriginal.zoom.value", { percent: number(zoom) })}</span>
          <IconButton
            // eslint-disable-next-line no-restricted-syntax -- «plus» is the icon name, not a plan
            icon="plus"
            label={t("importOriginal.zoom.in")}
            aria-disabled={zoomAt >= ZOOMS.length - 1}
            onClick={() => setZoom(ZOOMS[Math.min(zoomAt + 1, ZOOMS.length - 1)]!)}
          />
        </div>
        <IconButton
          icon={full ? "close" : "expand"}
          label={t(full ? "importOriginal.full.close" : "importOriginal.full")}
          pressed={full}
          onClick={() => setFull(!full)}
        />
      </header>

      {part.kind === "error" && part.key === key ? (
        <ErrorState
          placement="block"
          text={t("importOriginal.error")}
          code={part.failure.supportId ?? part.failure.code ?? undefined}
          onRetry={() => setTries(tries + 1)}
        />
      ) : data === null ? (
        <div aria-busy="true" role="status" aria-label={t("importOriginal.loading")}>
          <Skeleton variant="row" lines={6} />
        </div>
      ) : data.lines === 0 ? (
        <EmptyState
          placement="area"
          icon="documents"
          title={t("importOriginal.empty")}
          text={t("importOriginal.empty.text")}
        />
      ) : (
        <>
          <div
            className="imp-orig-scroll"
            role="region"
            aria-label={t("importOriginal.grid.label")}
            tabIndex={0}
          >
            <ChoiceGroup
              mode="select"
              label={t("importOriginal.grid.label")}
              value={selected === null ? null : String(selected)}
              onChange={(v) => (v === null ? undefined : onPick?.(Number(v)))}
            >
              <table className="imp-orig-grid" style={{ fontSize: `${zoom}%` }}>
                <thead>
                  <tr>
                    <th scope="col" className="imp-orig-corner" />
                    {Array.from({ length: data.columns }, (_, c) => (
                      <th key={c} scope="col">
                        {columnName(c)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr
                      key={r.row}
                      data-selected={r.row === selected || undefined}
                      data-header={r.row === data.headerRow || undefined}
                      data-mark={r.row === marked || undefined}
                      aria-current={r.row === selected ? "true" : undefined}
                    >
                      <th scope="row">
                        {r.row === marked ? (
                          <span className="ws-visually-hidden">{t("importOriginal.row.marked")} </span>
                        ) : null}
                        {known?.has(r.row) && onPick ? (
                          <ChoiceCard
                            kind="number"
                            value={String(r.row)}
                            aria-label={t("importOriginal.row.pick", { row: number(r.row) })}
                          >
                            {number(r.row)}
                          </ChoiceCard>
                        ) : (
                          number(r.row)
                        )}
                        {onType && r.row > (data.headerRow ?? 0) ? (
                          <Button
                            size="sm"
                            variant="quiet"
                            label={t("importQ.type.action")}
                            ariaLabel={t("importQ.type.of", { row: number(r.row) })}
                            onClick={() => onType(r.row)}
                          />
                        ) : null}
                      </th>
                      {r.cells.map((cell, c) => (
                        <td key={c}>
                          <bdi>{cell}</bdi>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </ChoiceGroup>
          </div>
          {data.width > data.columns ? (
            <p className="imp-note ws-muted">
              {t("importOriginal.cut", { columns: number(data.columns), width: number(data.width) })}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
