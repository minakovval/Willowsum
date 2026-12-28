import { useId } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { columnName } from "../OriginalPane.tsx";
import type { Reading } from "./readingApi.ts";

/** ENG-06@engine FR 8: in «Правила розбору», each column's role in plain words, or that it is not used. */
export function EngineColumns({ tables }: { tables: Reading["tables"] }) {
  const { t } = useI18n();
  const titleId = useId();
  const columns = tables.flatMap((x, at) => x.columns.map((c) => ({ ...c, table: at + 1 })));
  if (columns.length === 0) return null;
  return (
    <section className="imr-block" aria-labelledby={titleId}>
      <h2 id={titleId} className="imr-h">
        {t("importCard.columns.title")}
      </h2>
      <p className="imr-note ws-muted">{t("importCard.columns.lead")}</p>
      <ul className="imr-reading">
        {columns.map((c) => (
          <li key={`${c.table}:${c.column}`} className="ws-card imr-reading-item">
            <span className="imr-reading-col">
              <span className="imr-reading-letter">{columnName(c.column)}</span>
              {tables.length > 1 && <span>{t("importCard.columns.table", { n: c.table })}</span>}
              <span className="imr-reading-head">
                <bdi>{c.header ?? t("importCard.columns.noHeader")}</bdi>
              </span>
            </span>
            <span className="imr-reading-role">
              {t(`importCard.role.${c.role ?? "unused"}` as MessageKey)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
