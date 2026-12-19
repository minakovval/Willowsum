import type { MenuItem } from "../shell/MenuButton.tsx";
import { RowActions } from "../shell/MoreActions.tsx";
import { ListRow, type ListRowProps } from "../list/ListRow.tsx";

export interface ListRowTemplateProps extends ListRowProps {
  /** The actions of the row: «…» «Ще дії» at the end of the row, after the amount; none — no button. */
  actions?: readonly MenuItem[] | undefined;
}

/**
 * DS-24@ui-base FR 1 (R2) list-row template: the record's row (name, detail, status, amount, change; the whole row
 * opens the record) and, at its end and outside the opening area, the row's actions. `loading` is the skeleton in the
 * shape of the row. A page builds its lists only from this template.
 */
export function ListRowTemplate({ actions, className, ...row }: ListRowTemplateProps) {
  const hasActions = actions !== undefined && actions.length > 0;
  return (
    <div className="ws-list-row-template" data-actions={hasActions ? "true" : undefined}>
      <ListRow {...row} className={className} />
      {hasActions && !row.loading ? (
        <div className="ws-list-row-template__actions">
          <RowActions items={actions} />
        </div>
      ) : null}
    </div>
  );
}
