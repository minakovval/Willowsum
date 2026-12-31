import { useCallback, useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { IconSvg } from "../icons/Icon.tsx";
import { Tooltip } from "../tooltip/Tooltip.tsx";

export type SortDirection = "asc" | "desc";

/** `aria-*` and `data-*` attributes go to the `<th>` unchanged (a side marker, a test id). */
type PassThrough = { [K in `aria-${string}` | `data-${string}`]?: string | boolean | undefined };

export type SortHeaderProps = PassThrough & {
  /** The column's text (the page's, from i18n); it is also the button's accessible name. */
  label: string;
  /** The direction this column is sorted in; `undefined` for a column that can be sorted but is not the active one. */
  direction?: SortDirection | undefined;
  /** The intent: the column and the direction a press asks for (none → asc → desc → asc). The page sorts. */
  onSort: (next: SortDirection) => void;
  /** An optional tooltip of the button («Сортувати за: дата і час»). */
  title?: string | undefined;
  /** Fixes the hover or focus look of the button (the gallery); the pointer and Tab give the same look. */
  state?: "hover" | "focus" | undefined;
  /** For the `<th>` (alignment, width): the look of the button is the component's. */
  className?: string | undefined;
};

/** The direction a press asks for: a column that is not sorted ascending starts ascending, an ascending one flips. */
export const nextDirection = (direction: SortDirection | undefined): SortDirection =>
  direction === "asc" ? "desc" : "asc";

const ariaSortOf = (direction: SortDirection | undefined) =>
  direction === "asc" ? "ascending" : direction === "desc" ? "descending" : "none";

const iconOf = (direction: SortDirection | undefined) =>
  direction === "asc" ? "chevron-up" : direction === "desc" ? "chevron-down" : "chevrons-up-down";

/**
 * CMP-77@ui-base SortHeader: the column heading cell of a table that sorts. A `<th scope="col" aria-sort>` with a
 * `<button type="button">` (the column's text) and a 12 px direction indicator (`aria-hidden`; the direction is
 * spoken by `aria-sort` on the `<th>`). Enter and Space are the native button's. Only the page's table has columns
 * that do not sort: those get a plain `<th>` and no `aria-sort`. The order of the rows is the page's job; the
 * announcement of the change is the table's (`useSortAnnouncement`, `SortLiveRegion`), not the header's.
 */
export function SortHeader({ label, direction, onSort, title, state, className, ...rest }: SortHeaderProps) {
  const icon = iconOf(direction);
  return (
    <th scope="col" className={className} aria-sort={ariaSortOf(direction)} {...rest}>
      <Tooltip text={title ?? ""}>
        <button
          type="button"
          className="ws-sort-header"
          data-sort={direction ?? "none"}
          data-state={state}
          onClick={() => onSort(nextDirection(direction))}
        >
          <span>{label}</span>
          <span className="ws-sort-header-arrow" aria-hidden="true" data-icon={icon}>
            <IconSvg name={icon} px={12} />
          </span>
        </button>
      </Tooltip>
    </th>
  );
}

/**
 * The polite live region of a table that sorts (CMP-77 AC6): one per table, outside `<table>`, empty until the
 * first sort. Its text comes from `useSortAnnouncement`.
 */
export function SortLiveRegion({ message }: { message: string }) {
  return (
    <p className="ws-sort-live" role="status" aria-live="polite" data-sort-live="">
      {message}
    </p>
  );
}

/**
 * The text of the live region: «Відсортовано за: Назва, за зростанням». `announce(column, direction)` is called
 * by the table when the user changed the order.
 */
export function useSortAnnouncement() {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const announce = useCallback(
    (column: string, direction: SortDirection) => {
      setMessage(t("table.sort.announce", { column, direction: t(`table.sort.dir.${direction}`) }));
    },
    [t],
  );
  return { message, announce };
}
