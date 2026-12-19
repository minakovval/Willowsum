import { useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { SortHeader, SortLiveRegion, useSortAnnouncement, type SortDirection } from "@willowsum/ui";

/**
 * CMP-77@ui-base SortHeader in the design-system gallery, on synthetic rows: the states «неактивна», «за
 * зростанням», «за спаданням», «наведення» and «фокус» (the last two fixed with `data-state`; the pointer and Tab
 * give the same look), a very long column name, and a live table whose headings sort its rows and whose polite
 * live region (owned by the table) says what changed.
 */
const STATES = [
  { id: "inactive", title: "gallery.sortHeader.inactive", direction: undefined },
  { id: "asc", title: "gallery.sortHeader.asc", direction: "asc" },
  { id: "desc", title: "gallery.sortHeader.desc", direction: "desc" },
  { id: "hover", title: "gallery.sortHeader.hover", direction: undefined },
  { id: "focus", title: "gallery.sortHeader.focus", direction: "asc" },
] as const satisfies readonly { id: string; title: MessageKey; direction: SortDirection | undefined }[];

const ROWS: readonly { name: MessageKey; amount: string }[] = [
  { name: "gallery.sortHeader.row1", amount: "4200" },
  { name: "gallery.sortHeader.row2", amount: "900" },
  { name: "gallery.sortHeader.row3", amount: "1500" },
];

export function SortHeaderDemo() {
  const { t } = useI18n();
  const noop = () => undefined;
  const [sort, setSort] = useState<{ key: "name" | "amount"; direction: SortDirection } | undefined>();
  const { message, announce } = useSortAnnouncement();
  const sorted = [...ROWS].sort((a, b) => {
    if (!sort) return 0;
    const order =
      sort.key === "name"
        ? t(a.name).localeCompare(t(b.name))
        : a.amount.localeCompare(b.amount, undefined, { numeric: true });
    return sort.direction === "asc" ? order : -order;
  });
  const column = (key: "name" | "amount") =>
    key === "name" ? t("gallery.sortHeader.colName") : t("gallery.sortHeader.colAmount");
  const press = (key: "name" | "amount", direction: SortDirection) => {
    setSort({ key, direction });
    announce(column(key), direction);
  };
  return (
    <div className="gallery-button" data-case="sort-header">
      <p className="ws-muted">{t("gallery.sortHeader.intro")}</p>
      <table className="ws-table gallery-sort-header__states" data-case="sort-header-states">
        <caption className="ws-text-label ws-muted">{t("gallery.sortHeader.states")}</caption>
        <thead>
          <tr>
            {STATES.map((s) => (
              <SortHeader
                key={s.id}
                label={t(s.title)}
                direction={s.direction}
                onSort={noop}
                data-case={`sort-header-${s.id}`}
                state={s.id === "hover" || s.id === "focus" ? s.id : undefined}
              />
            ))}
            <th scope="col">{t("gallery.sortHeader.colPlain")}</th>
          </tr>
        </thead>
      </table>
      <div className="gallery-link__narrow" data-case="sort-header-long">
        <table className="ws-table">
          <caption className="ws-text-label ws-muted">{t("gallery.sortHeader.longTitle")}</caption>
          <thead>
            <tr>
              <SortHeader label={t("gallery.sortHeader.long")} direction="desc" onSort={noop} />
            </tr>
          </thead>
        </table>
      </div>
      <SortLiveRegion message={message} />
      <table className="ws-table" data-case="sort-header-live">
        <caption className="ws-text-label ws-muted">{t("gallery.sortHeader.live")}</caption>
        <thead>
          <tr>
            <SortHeader
              label={column("name")}
              direction={sort?.key === "name" ? sort.direction : undefined}
              onSort={(next) => press("name", next)}
            />
            <SortHeader
              label={column("amount")}
              direction={sort?.key === "amount" ? sort.direction : undefined}
              onSort={(next) => press("amount", next)}
            />
            <th scope="col">{t("gallery.sortHeader.colPlain")}</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.name}>
              <td>{t(r.name)}</td>
              <td>{r.amount}</td>
              <td />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
