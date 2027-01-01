import { useId } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { columnName } from "../OriginalPane.tsx";
import type { Reading } from "./readingApi.ts";

type Column = Reading["tables"][number]["columns"][number];

/**
 * ENG-06@engine FR 7: why the column has its role. A proof is by numbers only through the balances; a date is proven by
 * its look. A column without a role has no reason, only one still asked says so; nor has a proof stored without its code.
 */
function reasonOf({ role, basis, because }: Column): MessageKey | null {
  if (!basis || role === "unused") return null;
  if (basis === "open") return "importCard.columns.why.open";
  if (role === null) return null;
  if (basis === "person") return "importCard.columns.why.person";
  if (basis === "proof" && !because) return null;
  return because === "balance-chain" || because === "printed-rate"
    ? "importCard.columns.why.numbers"
    : "importCard.columns.why.look";
}

/** ENG-06@engine FR 8: in «Правила розбору», each column's role in plain words and why, or that it is not used. */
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
        {columns.map((c) => {
          const why = reasonOf(c);
          return (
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
              {why && <span className="imr-reading-by ws-muted">{t(why)}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
