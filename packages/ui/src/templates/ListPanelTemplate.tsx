import { useState, type ReactNode } from "react";
import { FilterChipsHost } from "../filter/FilterBar.tsx";
import { ListToolbar } from "../toolbar/ListToolbar.tsx";

export interface ListPanelTemplateProps {
  /** The accessible name of the toolbar («Керування списком»). */
  label: string;
  /** The search field: first in the row. */
  search?: ReactNode;
  /** The `FilterBar` («Фільтри · N»): second in the row; its chips stand in the row under the panel. */
  filters?: ReactNode;
  /** The quiet controls at the end of the row («Колонки», «Параметри»). */
  end?: ReactNode;
  /** The line «214 записів · 92 310,00 €» at the right of the row. */
  summary?: ReactNode;
  /** A polite announcement of a changed number of results. */
  status?: string | undefined;
  className?: string | undefined;
}

/**
 * DS-24@ui-base FR 1 (R2) panel above a list: search, then «Фільтри · N», the summary at the right; the chips of the
 * active filters with «Скинути все» last stand in a row of their own under the panel, and there is no such row
 * without active filters (CMP-32@PoC AC4). The toolbar keeps its keyboard model (CMP-60).
 */
export function ListPanelTemplate({
  label,
  search,
  filters,
  end,
  summary,
  status,
  className,
}: ListPanelTemplateProps) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <div className={["ws-list-panel", className].filter(Boolean).join(" ")}>
      <FilterChipsHost.Provider value={host}>
        <ListToolbar
          label={label}
          status={status}
          end={
            summary || end ? (
              <>
                {summary ? <p className="ws-list-panel__summary">{summary}</p> : null}
                {end}
              </>
            ) : undefined
          }
        >
          {search}
          {filters}
        </ListToolbar>
      </FilterChipsHost.Provider>
      <div ref={setHost} className="ws-list-panel__chips" />
    </div>
  );
}
