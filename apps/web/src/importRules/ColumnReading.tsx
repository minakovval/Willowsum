import { useId } from "react";
import { formatLocaleOf, useI18n, type MessageKey, type Translate } from "@willowsum/i18n";
import { columnName } from "../import/OriginalPane.tsx";
import { roleKey } from "./RulesGrid.tsx";
import { roleOf, type Recipe } from "./recipeModel.ts";
import type { LiveRows } from "./rulesApi.ts";

type Reading = Pick<LiveRows, "columns" | "unread">;
type Column = Reading["columns"][number];

/** The role of a column in plain words: a part of a date is named as such, any other role by its short label. */
export function roleText(t: Translate, c: Pick<Column, "role" | "part">): string {
  return c.part === null ? t(roleKey(c.role)) : t(`importRules.reading.part.${c.part}` as MessageKey);
}

/**
 * IMP-06@main-flows FR 1, IMP-09@main-flows FR 2 (owner acceptance of main-flows): «Як система прочитала колонки» — each
 * column's letter, header and role as the reading gives it, with who chose it (the system, or the person's rule). The
 * day, month and year columns say they make the date. The change is made above the column in the table below.
 */
export function ColumnReading({ columns, recipe }: { columns: Reading["columns"]; recipe: Recipe }) {
  const { t } = useI18n();
  const titleId = useId();
  if (columns.length === 0) return null;
  const parts = ["day", "month", "year"].map((p) => columns.find((c) => c.part === p));
  const made = parts.every((p) => p !== undefined);
  // The column that gives the date of a row (as shown: the person's role over the system's); the three parts are then
  // only the fallback for the rows where it is empty, a time or «N/A» (events.ts).
  const shownRole = (c: Column) => roleOf(recipe, c.column) || (c.part === null ? c.role : "");
  const dateColumn = columns.find((c) => shownRole(c) === "date");
  const named = (c: Column | undefined) => (c ? (c.header ?? columnName(c.column - 1)) : "");
  return (
    <section className="imr-block" aria-labelledby={titleId}>
      <h2 id={titleId} className="imr-h">
        {t("importRules.reading.title")}
      </h2>
      <p className="imr-note ws-muted">{t("importRules.reading.lead")}</p>
      {made ? (
        <p className="imr-note" data-testid="date-from-parts">
          {t(dateColumn ? "importRules.reading.dateFallback" : "importRules.reading.dateParts", {
            date: dateColumn ? columnName(dateColumn.column - 1) : "",
            day: named(parts[0]),
            month: named(parts[1]),
            year: named(parts[2]),
          })}
        </p>
      ) : null}
      <ul className="imr-reading">
        {columns.map((c) => {
          // IMP-09@main-flows FR 2: the person's own role is shown as chosen — a role of the person's table (note,
          // category …) is «ignore» for the engine, and an ignored day keeps its date part in the engine's reading.
          const mine = roleOf(recipe, c.column);
          const own = mine !== "";
          const shown = own ? { role: mine, part: null } : c;
          return (
            <li
              key={c.column}
              className="ws-card imr-reading-item"
              data-ignored={shown.role === "ignore" || undefined}
            >
              <span className="imr-reading-col">
                <span className="imr-reading-letter">{columnName(c.column - 1)}</span>
                <span className="imr-reading-head">{c.header ?? t("importRules.reading.noHeader")}</span>
              </span>
              <span className="imr-reading-role">{roleText(t, shown)}</span>
              <span className="imr-reading-by ws-muted">
                {t(own ? "importRules.reading.byYou" : "importRules.reading.bySystem")}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const FORMS = ["one", "few", "many", "other"] as const;

/**
 * IMP-08@main-flows FR 3 (owner acceptance of main-flows): the rows that were not read — how many (the real count),
 * what it means (they do not look like transactions and are not imported) and a few examples, each with its reason, so
 * the person can change the rules. The wording of the lead is the lead's proposal, kept in the strings.
 */
export function UnreadBlock({ unread }: { unread: Reading["unread"] }) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const number = (n: number) => new Intl.NumberFormat(locale).format(n);
  const rule = new Intl.PluralRules(formatLocaleOf(locale)).select(unread.count);
  const form = (FORMS as readonly string[]).includes(rule) ? rule : "other";
  return (
    <section className="imr-block" aria-labelledby={titleId} data-testid="unread-rows">
      <h2 id={titleId} className="imr-h">
        {t("importRules.unread.title")}
      </h2>
      {unread.count === 0 ? (
        <p className="imr-note ws-muted">{t("importRules.unread.none")}</p>
      ) : (
        <>
          <p className="imr-note" role="status">
            {t(`importRules.unread.text.${form}` as MessageKey, { count: number(unread.count) })}
          </p>
          <p className="imr-note ws-muted">{t("importRules.unread.examples")}</p>
          <ul className="imr-unread">
            {unread.examples.map((e) => (
              <li key={e.row}>
                {t("importRules.unread.example", {
                  row: number(e.row),
                  reason: t(`importRules.unread.reason.${e.reason}` as MessageKey),
                })}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
