import { useId } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { columnName } from "../OriginalPane.tsx";
import type { Reading } from "./readingApi.ts";

/**
 * ENG-06@engine FR 8, AC 4: in «Правила розбору», for a file read by the new engine — each column's role and the basis
 * of the role in plain words; a column without a role says it is not used.
 */
export function EngineColumns({ tables }: { tables: Reading["tables"] }) {
  const { t } = useI18n();
  const titleId = useId();
  const columns = tables.flatMap((table) =>
    table.columns.map((c) => ({ ...c, key: `${table.firstRecord}:${c.column}` })),
  );
  if (columns.length === 0) return null;
  return (
    <section className="imr-block" aria-labelledby={titleId}>
      <h2 id={titleId} className="imr-h">
        {t("importCard.columns.title")}
      </h2>
      <p className="imr-note ws-muted">{t("importCard.columns.lead")}</p>
      <ul className="imr-reading">
        {columns.map((c) => (
          <li key={c.key} className="ws-card imr-reading-item">
            <span className="imr-reading-col">
              <span className="imr-reading-letter">{columnName(c.column)}</span>
              <span className="imr-reading-head">
                <bdi>{c.header ?? t("importCard.columns.noHeader")}</bdi>
              </span>
            </span>
            <span className="imr-reading-role">
              {t(`importCard.role.${c.role ?? "unused"}` as MessageKey)}
            </span>
            {c.role && c.role !== "unused" && c.basis ? (
              <span className="imr-reading-by ws-muted">
                {t(`importCard.basis.${c.basis}` as MessageKey)}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
