import { formatDate, type Locale, type Translate } from "@willowsum/i18n";
import { formatPeriodRange } from "@willowsum/ui";
import { activeCount, without, type TxFilters } from "./filters.ts";

/** More chosen accounts than this are said by their number. */
const NAMED_MAX = 3;

/** «рахунок: Готівка», «рахунки: А, Б», «обрано рахунків: 5» — only names the person's own list of accounts has. */
export function accountsPhrase(
  t: Translate,
  ids: readonly string[],
  names: ReadonlyMap<string, string>,
): string {
  const known = ids.flatMap((id) => names.get(id) ?? []);
  if (known.length < ids.length || ids.length > NAMED_MAX)
    return t("scope.accounts.count", { count: String(ids.length) });
  return known.length === 1
    ? t("scope.accounts.one", { name: known[0]! })
    : t("scope.accounts.some", { names: known.join(", ") });
}

function periodPhrase(t: Translate, locale: Locale, from: string, to: string): string {
  if (from && to && from <= to)
    return t("tx.summary.period.range", { range: formatPeriodRange(locale, from, to) });
  const parts = [
    from ? t("tx.summary.period.from", { from: formatDate(locale, from) }) : "",
    to ? t("tx.summary.period.to", { to: formatDate(locale, to) }) : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : t("tx.summary.period.all");
}

/**
 * FIN-03@PoC FR 13, UX guide 3.6 and 20.6: what the totals above the list cover — the period and the accounts of the
 * filters they were read with; any other condition makes them totals of the found records.
 */
export function totalsScope(
  t: Translate,
  locale: Locale,
  view: { search: string; filters: TxFilters },
  names: ReadonlyMap<string, string>,
): string {
  const f = view.filters;
  const period = periodPhrase(t, locale, f.dateFrom, f.dateTo);
  const accounts = f.accounts.length > 0 ? accountsPhrase(t, f.accounts, names) : t("scope.accounts.all");
  const narrowed = view.search.trim() !== "" || activeCount(without(without(f, "period"), "accounts")) > 0;
  return t(narrowed ? "tx.summary.scope.found" : "tx.summary.scope", { period, accounts });
}
