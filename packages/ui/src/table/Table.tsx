import { Fragment, useEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { formatNumber, useI18n, type MessageKey } from "@willowsum/i18n";
import { SortHeader, SortLiveRegion, useSortAnnouncement } from "../sort-header/SortHeader.tsx";
import { EmptyState } from "../states/EmptyState.tsx";
import { ErrorState } from "../states/ErrorState.tsx";
import { Skeleton } from "../skeleton/Skeleton.tsx";
import { TruncatedText } from "../tooltip/Tooltip.tsx";
import { useColumnFit } from "./useColumnFit.ts";

export type TableSortDirection = "asc" | "desc";

export interface TableColumn {
  /** Key of the cell in `TableRow.cells` and of the sort. */
  key: string;
  /** The heading text (the consumer's, from i18n). */
  label: string;
  /** `end` for amounts; text stays at the start. An `amount` column is always at the end. */
  align?: "start" | "end";
  /** `amount`: tabular digits, aligned to the end, never truncated by the table (the consumer abbreviates). */
  type?: "text" | "amount" | "badge" | "decision";
  /**
   * Comparison variant (CMP-26@main-flows): the id of the side (`TableProps.sides`) this column belongs to. The
   * columns of one side are next to each other; a column without a side (the match column, the decision) follows
   * the sides.
   */
  side?: string;
  /** A share of the container, «30%»: the schema decides, the cell text never does (CMP-26 «Вміст»). */
  width?: string;
  /** A column the ColumnPicker hid is not drawn. */
  hidden?: boolean;
  /** The heading text is for screen readers only (a column of row actions: «Дії»). */
  labelHidden?: boolean;
  /** The heading is a button that sorts (the consumer owns the order). */
  sortable?: boolean;
  /** The sort button's tooltip («Сортувати за: дата і час»), the same words as a sort menu outside the table. */
  sortTitle?: string;
}

export interface TableRow {
  id: string;
  /** A string is one line cut with «…» and a tooltip; a node (an amount, a badge) is drawn as it is. */
  cells: Readonly<Record<string, ReactNode>>;
  /** The record's name: the accessible name of a row that opens («Кредитна ··9021»). */
  label?: string;
  /** The accessible name of the row's selection box («Вибрати Кредитна ··9021»); by default `label`. */
  selectLabel?: string;
  /**
   * A full-width line drawn right after the row (an expanded record). The consumer owns the toggle (a button with
   * `aria-expanded` in one of its cells) and passes `detail` only while the row is open.
   */
  detail?: ReactNode;
  /** Columns whose cell this record differs in (comparison variant): the cell gets the `tint-warning` background. */
  marks?: Readonly<Record<string, "diff">>;
  /** `info`: the row and its `detail` are on `tint-info` (a row with an open question under it). */
  tone?: "info";
  /** The selection box of this row is off, and this is why (shown beside it as a tooltip and read with it). */
  selectDisabled?: string;
}

/** A side of the comparison variant: its id (`TableColumn.side`) and the source's name above its columns. */
export interface TableSide {
  id: string;
  label: string;
}

export interface TableProps {
  /** The table's accessible name (`aria-label`). */
  caption: string;
  columns: readonly TableColumn[];
  rows: readonly TableRow[];
  /** `ready` (default), `loading` (skeleton rows), `empty`, `error`. */
  state?: "ready" | "loading" | "empty" | "error";
  sort?: { key: string; direction: TableSortDirection } | undefined;
  /** A heading was pressed: the consumer picks the direction (the same column flips it). */
  onSort?: ((key: string) => void) | undefined;
  /** Comparison variant: two (or more) sides, each a group of mirrored columns under the source's name. */
  sides?: readonly TableSide[] | undefined;
  /** The summary line over the table: the record count (formatted here) and the total (a cell from the consumer). */
  summary?: { count: number; total?: ReactNode } | undefined;
  /** Widget variant: 44 px rows, 12 px padding; rows stay rows in a narrow container. */
  flat?: boolean;
  /** `false`: the columns never turn the rows into cards in a container from 520 px up (a table that scrolls in its own box). */
  cards?: boolean;
  /** Bulk-action mode: the first column holds a checkbox per row. */
  selection?:
    | {
        selected: ReadonlySet<string>;
        onChange: (id: string, checked: boolean) => void;
        /**
         * The heading's box that ticks every row of the page («Вибрати сторінку»; DAT-03@PoC FR 1). Without it the
         * heading cell only names the column.
         */
        page?:
          | {
              checked: boolean;
              /** Some, not all: the box is mixed (`indeterminate`). */
              indeterminate?: boolean | undefined;
              label: string;
              onChange: (checked: boolean) => void;
            }
          | undefined;
      }
    | undefined;
  /** The heading's page box (`selection.page`), for the focus after the selection is cleared. */
  selectPageRef?: Ref<HTMLInputElement> | undefined;
  /** A row that opens its record: focusable, Enter and a click open it. */
  onOpen?: ((row: TableRow) => void) | undefined;
  /** The empty state; by default a short text. */
  empty?: ReactNode;
  /** The error state: «Спробувати ще раз» and the support code. */
  error?: { onRetry: () => void; code?: string | undefined } | undefined;
  /** Pagination (CMP-13) or any footer under the table. */
  footer?: ReactNode;
  /**
   * The table's polite live region says «Відсортовано за: …» after a heading press (CMP-77 AC6). A page that
   * announces the order itself, also for sorts from outside the table (a menu), turns it off.
   */
  announceSort?: boolean | undefined;
  className?: string | undefined;
}

/** A box that can be mixed: `indeterminate` is a DOM property, not an attribute. */
function PageCheck({
  page,
  boxRef,
}: {
  page: {
    checked: boolean;
    indeterminate?: boolean | undefined;
    label: string;
    onChange: (c: boolean) => void;
  };
  boxRef: Ref<HTMLInputElement> | undefined;
}) {
  const own = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const box = own.current?.querySelector("input");
    if (box) box.indeterminate = Boolean(page.indeterminate) && !page.checked;
  }, [page.indeterminate, page.checked]);
  return (
    <span ref={own}>
      <input
        ref={boxRef}
        type="checkbox"
        className="ws-row-check"
        checked={page.checked}
        aria-checked={page.indeterminate && !page.checked ? "mixed" : undefined}
        aria-label={page.label}
        onChange={(e) => page.onChange(e.target.checked)}
      />
    </span>
  );
}

/** The text of the first cell that is a string: the last name a selection box can take. */
function firstText(row: TableRow, columns: readonly TableColumn[]): string | undefined {
  for (const c of columns) {
    const cell = row.cells[c.key];
    if (typeof cell === "string") return cell;
  }
  return undefined;
}

const FORMS = ["one", "few", "many", "other"] as const;

function countText(
  t: (key: MessageKey, values?: Record<string, string>) => string,
  locale: Parameters<typeof formatNumber>[0],
  count: number,
): string {
  const rule = new Intl.PluralRules(locale === "en" ? "en" : "uk").select(count);
  const form = (FORMS as readonly string[]).includes(rule) ? rule : "other";
  return t(`table.summary.count.${form}` as MessageKey, { count: formatNumber(locale, String(count)) });
}

/**
 * CMP-26@PoC Table: a dense, semantic table (`table`, `th scope`, a sort button with `aria-sort`) that never
 * scrolls sideways: in a container narrower than 520 px every row is a card (CSS container query, `.ws-dtable`), and
 * so it is in a wider one where the columns do not fit (`useColumnFit`, `data-cards`).
 * The consumer owns the rows, the order and the money: amounts arrive as cells, nothing is calculated here.
 * Loading is a skeleton, empty and error are states in the frame.
 */
export function Table({
  caption,
  columns,
  rows,
  state = "ready",
  sort,
  onSort,
  sides,
  summary,
  flat = false,
  cards = true,
  selection,
  selectPageRef,
  onOpen,
  empty,
  error,
  footer,
  announceSort = true,
  className,
}: TableProps) {
  const { t, locale } = useI18n();
  const live = useSortAnnouncement();
  // The label of the heading the user pressed, until the consumer's new `sort` arrives: the text says what the
  // consumer really did (the direction), not what the table guessed.
  const pressed = useRef<string | null>(null);
  const { announce } = live;
  useEffect(() => {
    if (pressed.current !== null && sort) {
      announce(pressed.current, sort.direction);
      pressed.current = null;
    }
  }, [sort, announce]);
  const shown = columns.filter((c) => !c.hidden);
  const wrap = useRef<HTMLDivElement | null>(null);
  // A `flat` widget keeps its rows as rows at every width.
  useColumnFit(wrap, !flat && cards);

  const rowKeys = (e: KeyboardEvent<HTMLTableRowElement>, row: TableRow) => {
    // Enter on the row itself opens it; Enter on a checkbox or a link inside keeps its own meaning.
    if (e.key === "Enter" && e.target === e.currentTarget) {
      e.preventDefault();
      onOpen?.(row);
    }
  };

  const cls = ["ws-dtable-wrap", flat ? "ws-dtable-wrap--flat" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  // The header row over the sides: one cell per run of columns of the same side (a column of no side is a blank).
  const runs: { side: string | undefined; span: number }[] = [];
  if (sides) {
    for (const c of shown) {
      const last = runs[runs.length - 1];
      if (last && last.side === c.side) last.span += 1;
      else runs.push({ side: c.side, span: 1 });
    }
  }
  const sideStart = (c: TableColumn, i: number) => {
    const prev = shown[i - 1];
    return Boolean(sides && c.side && prev && prev.side !== c.side);
  };
  const sideName = (id: string) => sides?.find((x) => x.id === id)?.label ?? id;
  const showSummary = summary && (state === "ready" || state === "empty");

  return (
    <div className={cls} ref={wrap}>
      <div className="ws-dtable-frame">
        {showSummary && (
          <p className="ws-dtable-summary" data-testid="table-summary">
            <span>{countText(t, locale, summary.count)}</span>
            {summary.total !== undefined && (
              <>
                <span aria-hidden="true"> · </span>
                <span className="ws-dtable-total">{summary.total}</span>
              </>
            )}
          </p>
        )}
        {state === "loading" && (
          <div className="ws-dtable-state">
            <Skeleton variant="row" lines={5} />
          </div>
        )}
        {state === "empty" &&
          (empty ?? (
            <EmptyState placement="block" title={t("table.empty.title")} text={t("table.empty.text")} />
          ))}
        {state === "error" && (
          <ErrorState
            placement="block"
            text={t("table.error.body")}
            code={error?.code}
            onRetry={() => error?.onRetry()}
          />
        )}
        {state === "ready" && announceSort && onSort && <SortLiveRegion message={live.message} />}
        {state === "ready" && (
          <table className="ws-dtable" aria-label={caption}>
            <colgroup>
              {selection && <col className="ws-dtable-selectcol" />}
              {shown.map((c) => (
                <col key={c.key} {...(c.width ? { style: { width: c.width } } : {})} />
              ))}
            </colgroup>
            <thead>
              {sides && (
                <tr className="ws-dtable-sides">
                  {selection && <td aria-hidden="true" />}
                  {runs.map((r, i) => {
                    const side = sides.find((x) => x.id === r.side);
                    return side ? (
                      <th
                        key={`${r.side}-${i}`}
                        scope="colgroup"
                        colSpan={r.span}
                        className="ws-dtable-side"
                        data-side-start={i > 0 ? "true" : undefined}
                      >
                        {side.label}
                      </th>
                    ) : (
                      <td key={`blank-${i}`} colSpan={r.span} aria-hidden="true" />
                    );
                  })}
                </tr>
              )}
              <tr>
                {selection && (
                  <th scope="col" className="ws-dtable-select">
                    {selection.page ? (
                      <PageCheck page={selection.page} boxRef={selectPageRef} />
                    ) : (
                      <span className="ws-visually-hidden">{t("table.select")}</span>
                    )}
                  </th>
                )}
                {shown.map((c, i) => {
                  const active = sort?.key === c.key ? sort.direction : undefined;
                  const end = c.align === "end" || c.type === "amount";
                  return c.sortable && onSort ? (
                    <SortHeader
                      key={c.key}
                      label={c.label}
                      direction={active}
                      title={c.sortTitle}
                      className={end ? "ws-dtable-end" : undefined}
                      data-side-start={sideStart(c, i) ? "true" : undefined}
                      onSort={() => {
                        pressed.current = c.label;
                        onSort(c.key);
                      }}
                    />
                  ) : (
                    <th
                      key={c.key}
                      scope="col"
                      className={end ? "ws-dtable-end" : undefined}
                      data-side-start={sideStart(c, i) ? "true" : undefined}
                    >
                      {c.labelHidden ? <span className="ws-visually-hidden">{c.label}</span> : c.label}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const selected = selection?.selected.has(row.id) ?? false;
                return (
                  <Fragment key={row.id}>
                    <tr
                      className="ws-dtable-row"
                      data-selected={selected ? "true" : undefined}
                      data-open={onOpen ? "true" : undefined}
                      data-tone={row.tone}
                      data-row-id={row.id}
                      // A row with a question under it takes the focus back when the question closes.
                      tabIndex={onOpen ? 0 : row.detail ? -1 : undefined}
                      aria-label={onOpen ? row.label : undefined}
                      onKeyDown={onOpen ? (e) => rowKeys(e, row) : undefined}
                      onClick={
                        onOpen
                          ? (e) => {
                              if ((e.target as HTMLElement).closest("input, button, a")) return;
                              onOpen(row);
                            }
                          : undefined
                      }
                    >
                      {selection && (
                        <td className="ws-dtable-select">
                          <span title={row.selectDisabled}>
                            <input
                              type="checkbox"
                              className="ws-row-check"
                              checked={selected}
                              disabled={row.selectDisabled !== undefined}
                              aria-label={
                                row.selectLabel ?? row.label ?? firstText(row, shown) ?? t("table.select")
                              }
                              aria-description={row.selectDisabled}
                              onChange={(e) => selection.onChange(row.id, e.target.checked)}
                            />
                          </span>
                        </td>
                      )}
                      {shown.map((c, i) => {
                        const cell = row.cells[c.key];
                        const end = c.align === "end" || c.type === "amount";
                        return (
                          <td
                            key={c.key}
                            data-label={c.label}
                            // A card has no heading row: a mirrored column names its side as well.
                            data-side={c.side ? sideName(c.side) : undefined}
                            data-first={i === 0 && !c.side ? "true" : undefined}
                            data-diff={row.marks?.[c.key] === "diff" ? "true" : undefined}
                            data-side-start={sideStart(c, i) ? "true" : undefined}
                            className={
                              [
                                end ? "ws-dtable-end ws-tabular" : "",
                                c.type === "badge" ? "ws-dtable-badge" : "",
                                c.type === "decision" ? "ws-dtable-decision" : "",
                              ]
                                .filter(Boolean)
                                .join(" ") || undefined
                            }
                          >
                            {typeof cell === "string" && c.type !== "amount" ? (
                              <TruncatedText text={cell} />
                            ) : (
                              cell
                            )}
                          </td>
                        );
                      })}
                    </tr>
                    {row.detail !== undefined && row.detail !== null && row.detail !== false && (
                      <tr className="ws-dtable-detail" data-tone={row.tone}>
                        <td colSpan={shown.length + (selection ? 1 : 0)} data-first="true">
                          {row.detail}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
        {footer && state !== "error" && <div className="ws-dtable-footer">{footer}</div>}
      </div>
    </div>
  );
}
