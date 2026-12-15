import { useState } from "react";
import { formatNumber, useI18n } from "@willowsum/i18n";
import { Table, type TableProps, type TableRow } from "../table/Table.tsx";
import { TablePanel } from "../table/TablePanel.tsx";

export interface AcceptRow extends TableRow {
  /** The row already has the value (the system's proposal or the person's choice): it is ticked. */
  hasValue: boolean;
}

export interface AcceptTemplateProps extends Omit<
  TableProps,
  "rows" | "selection" | "footer" | "selectPageRef"
> {
  rows: readonly AcceptRow[];
  /** The value in two forms: `with` — «категорією» (the status line), `choose` — «категорію» («Спершу оберіть категорію»). */
  value: { with: string; choose: string };
  /** The ticked rows were accepted: only their values are saved. */
  onAccept: (ids: readonly string[]) => void;
}

/**
 * CMP-26@main-flows «Прийняти пропозиції»: a table where the system proposes a value in each row and the person accepts
 * them. The first column is a box per row; a row with a value is ticked at once (on `surface-300`, as a selected row), a
 * row without one has an empty, disabled box with the reason, and gets ticked the moment a value appears. The heading's
 * box ticks or unticks every row that can be accepted and is mixed when only some are ticked. The panel under the table
 * says how many rows with a value are ticked and holds the one primary button. It is not the CMP-73 selection bar.
 */
export function AcceptTemplate({ rows, value, onAccept, ...table }: AcceptTemplateProps) {
  const { t, locale } = useI18n();
  // Only what the person unticked is kept: a row that gets a value is therefore ticked by itself.
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const eligible = rows.filter((r) => r.hasValue);
  const ticked = eligible.filter((r) => !unticked.has(r.id));
  const all = eligible.length > 0 && ticked.length === eligible.length;
  const count = formatNumber(locale, String(ticked.length));
  const toggle = (id: string, checked: boolean) =>
    setUnticked((prev) => {
      const next = new Set(prev);
      if (checked) next.delete(id);
      else next.add(id);
      return next;
    });
  const shown = rows.map<TableRow>(({ hasValue, ...row }) =>
    hasValue ? row : { ...row, selectDisabled: t("table.accept.first", { value: value.choose }) },
  );
  return (
    <div className="ws-dtable-accept">
      <Table
        {...table}
        rows={shown}
        selection={{
          selected: new Set(ticked.map((r) => r.id)),
          onChange: toggle,
          page: {
            checked: all,
            indeterminate: ticked.length > 0 && !all,
            label: t("table.accept.all"),
            onChange: (checked) => setUnticked(checked ? new Set() : new Set(eligible.map((r) => r.id))),
          },
        }}
      />
      {table.state === undefined || table.state === "ready" ? (
        <TablePanel
          label={t("table.accept.panel")}
          status={t("table.accept.status", { value: value.with, count })}
          action={{
            label: t("table.accept.action", { count }),
            onClick: () => onAccept(ticked.map((r) => r.id)),
            disabled: ticked.length === 0,
          }}
        />
      ) : null}
    </div>
  );
}
