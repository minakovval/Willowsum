import { useMemo } from "react";
import { useT } from "@willowsum/i18n";
import type { MenuItem } from "../shell/MenuButton.tsx";
import { RowActions } from "../shell/MoreActions.tsx";
import { Table, type TableColumn, type TableProps, type TableRow } from "../table/Table.tsx";

const ACTIONS_KEY = "__actions";

export interface TableTemplateProps extends Omit<TableProps, "columns" | "rows"> {
  columns: readonly TableColumn[];
  rows: readonly (TableRow & {
    /** The actions of this row: the «…» menu «Ще дії» at the end of the row; none — no button. */
    actions?: readonly MenuItem[] | undefined;
  })[];
}

/**
 * DS-24@ui-base FR 1 (R2) table template: the heading row (capitals on `surface-100`, sort buttons, the page box), the
 * rows without horizontal lines, and the row of actions — a last column whose «…» button opens the actions of the
 * row. A page builds its tables only from this template; the actions column has a hidden heading «Дії».
 */
export function TableTemplate({ columns, rows, ...table }: TableTemplateProps) {
  const t = useT();
  const hasActions = rows.some((r) => r.actions && r.actions.length > 0);
  const all = useMemo<readonly TableColumn[]>(
    () =>
      hasActions
        ? [
            ...columns,
            {
              key: ACTIONS_KEY,
              label: t("template.table.actions"),
              align: "end",
              width: "10%",
              labelHidden: true,
            },
          ]
        : columns,
    [columns, hasActions, t],
  );
  const withActions = useMemo<readonly TableRow[]>(
    () =>
      hasActions
        ? rows.map(({ actions, ...row }) => ({
            ...row,
            cells: {
              ...row.cells,
              [ACTIONS_KEY]: actions && actions.length > 0 ? <RowActions items={actions} /> : null,
            },
          }))
        : rows,
    [rows, hasActions],
  );
  return <Table {...table} columns={all} rows={withActions} />;
}
