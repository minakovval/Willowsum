import { Money } from "@willowsum/domain-kernel";
import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { DerivedSort, ListCondition } from "../../../../platform/lists/list-engine.ts";
import type { ListTotals } from "../../../../platform/lists/list-total.ts";
import type { ListAccountNames, ListMerchantNames } from "./services.ts";

/**
 * FIN-03@PoC FR 13 (E-2, server part of the sort and the search): the list orders and searches by what a row SHOWS —
 * the same sources in the same order as `apps/web/src/transactions/shown.ts` — not by the stored columns.
 *
 * Name: the other account of an own transfer (only a readable one), else the first non-empty of the merchant's cleaned
 * name (the stored `merchant_key` of a counterparty or bank-description merchant), the counterparty, the bank's
 * description (`bank_description`). Amount: in the space's currency at the official rate of the record's date
 * (`baseAmount` of the list item): a record in that currency as it is, a record with no rate on or before its date has
 * none — it goes last in both directions.
 *
 * Those values live in other modules (merchants, accounts, fx-rates), so no SQL crosses a module: step 1 reads, once
 * per request, the names of the merchants and pair accounts and the rates of the distinct (currency, date) pairs of the
 * space through the ports as a JSON object each; step 2 hands them to the query as parameters (`$n::jsonb`), and the
 * database orders and matches with them. All reads are bound to the caller's space; the expressions are written here,
 * never from the request.
 */
export const SHOWN_NAME_SORT = "shownName";
export const BASE_AMOUNT_SORT = "baseAmount";

/** A unit big enough that a rate keeps its digits in `Money` (the rate is the converted unit / this). */
const RATE_UNITS = "1000000000";

interface ShownMaps {
  /** merchant key → cleaned merchant name */
  readonly merchants: Readonly<Record<string, string>>;
  /** account id → account name (readable accounts only) */
  readonly accounts: Readonly<Record<string, string>>;
}

/** Step 1 for the name: the names the shown name may take from other modules. */
export async function readShownMaps(
  q: ModuleQueryRunner,
  householdId: string,
  ports: { merchantNames: ListMerchantNames | null; accountNames: ListAccountNames | null },
): Promise<ShownMaps> {
  const { rows: keys } = await q.query<{ key: string }>(
    `SELECT DISTINCT merchant_key AS key FROM transactions
      WHERE household_id = $1 AND merchant_key IS NOT NULL
        AND merchant_source IN ('counterparty', 'bank_description')`,
    [householdId],
  );
  const { rows: pairs } = await q.query<{ id: string }>(
    `SELECT DISTINCT account_id::text AS id FROM transactions WHERE household_id = $1 AND transfer_id IS NOT NULL`,
    [householdId],
  );
  const merchants: Record<string, string> = {};
  if (ports.merchantNames && keys.length > 0)
    for (const [key, merchant] of await ports.merchantNames.namesByKeys(
      householdId,
      keys.map((k) => k.key),
    ))
      merchants[key] = merchant.name;
  const accounts: Record<string, string> = {};
  if (ports.accountNames && pairs.length > 0)
    for (const [id, name] of await ports.accountNames.names(
      householdId,
      pairs.map((p) => p.id),
    ))
      accounts[id] = name;
  return { merchants, accounts };
}

/** The shown name as SQL: `$first` is the merchants' JSON object, `$first+1` the accounts'. Null — no name at all. */
function shownNameSql(first: number): string {
  const pair = `(SELECT a.account_id::text
                   FROM transfers f
                   JOIN transactions a ON a.household_id = f.household_id
                    AND a.id = CASE WHEN f.outflow_id = transactions.id THEN f.inflow_id ELSE f.outflow_id END
                  WHERE f.household_id = transactions.household_id AND f.id = transactions.transfer_id)`;
  const merchant = `CASE WHEN merchant_source IN ('counterparty', 'bank_description')
                         THEN ($${first}::jsonb ->> merchant_key) END`;
  return `COALESCE(NULLIF(btrim($${first + 1}::jsonb ->> ${pair}), ''), NULLIF(btrim(${merchant}), ''),
                   NULLIF(btrim(counterparty), ''), NULLIF(btrim(bank_description), ''))`;
}

export function shownNameSort(maps: ShownMaps): DerivedSort {
  return (first) => ({
    sql: `lower(${shownNameSql(first)})`,
    params: [JSON.stringify(maps.merchants), JSON.stringify(maps.accounts)],
  });
}

/**
 * The search by the shown name (on top of counterparty and description, which `search_text` holds): a row matches when
 * either contains every `has` value (several search filters are ANDed, like any filters).
 */
export function shownSearchCondition(maps: ShownMaps, terms: readonly string[]): ListCondition | null {
  if (terms.length === 0) return null;
  return (first) => ({
    sql: terms
      .map(
        (_, i) =>
          `("search_text" ILIKE $${first + 2 + i}::text ESCAPE '\\' OR ${shownNameSql(first)} ILIKE $${first + 2 + i}::text ESCAPE '\\')`,
      )
      .join(" AND "),
    params: [
      JSON.stringify(maps.merchants),
      JSON.stringify(maps.accounts),
      ...terms.map((t) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`),
    ],
  });
}

/** The most distinct names, and the most distinct descriptions, read for a corrected search (the most frequent). */
export const SEARCH_TEXTS_MAX = 20_000;

/**
 * FIN-03@PoC FR 43: what the words of a corrected search may come from — the shown name, counterparty and description
 * of the rows the list shows: the caller's space, `listed_hidden` as the list filters it (a rolled-back row is in
 * neither). Names and descriptions are capped apart, so that unique descriptions never push the names out.
 */
export async function readSearchTexts(
  q: ModuleQueryRunner,
  householdId: string,
  maps: ShownMaps,
  hidden: boolean,
): Promise<{ text: string; count: number }[]> {
  const top = (text: string) =>
    `(SELECT text, count(*)::int AS count FROM (SELECT ${text} AS text FROM rows) t
       WHERE text <> '' GROUP BY text ORDER BY count DESC, text LIMIT $5::int)`;
  const { rows } = await q.query<{ text: string; count: number }>(
    `WITH rows AS (
       SELECT concat_ws(' ', ${shownNameSql(1)}, NULLIF(counterparty, ${shownNameSql(1)})) AS name, description
         FROM transactions WHERE household_id = $3 AND listed_hidden = $4)
     ${top("name")} UNION ALL ${top("description")}`,
    [JSON.stringify(maps.merchants), JSON.stringify(maps.accounts), householdId, hidden, SEARCH_TEXTS_MAX],
  );
  return rows;
}

const SEARCH_RE = /^search\.has:([\s\S]*)$/;

/** The longest text of one `search.has`. */
export const SEARCH_TEXT_MAX = 200;

/** The request's filters without `search.has` (the route searches them itself), and their texts, validated as the list does. */
export function takeSearchFilters(filter: readonly string[]): { rest: string[]; terms: string[] } {
  const rest: string[] = [];
  const terms: string[] = [];
  for (const item of filter) {
    const match = SEARCH_RE.exec(item);
    if (!match) {
      rest.push(item);
      continue;
    }
    const text = match[1]!;
    if (text === "" || text.length > SEARCH_TEXT_MAX || text.includes("\u0000"))
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "query", path: "filter", issue: "invalid_value" }],
      });
    terms.push(text);
  }
  return { rest, terms };
}

/** Whether `sort` names a computed field. */
export function usesShownSort(sort: string | undefined, name: string): boolean {
  return (sort ?? "").split(",").some((k) => (k.startsWith("-") ? k.slice(1) : k) === name);
}

/**
 * Step 1 for the amount: the factor of each distinct (currency, date) of the space, `currency|date` → the amount of
 * `RATE_UNITS` units in the space's currency; a pair with no rate is left out (its rows sort last).
 */
export async function baseAmountSort(
  q: ModuleQueryRunner,
  householdId: string,
  conversion: { totals: ListTotals; reportingCurrency: string; today: string },
): Promise<DerivedSort> {
  const { rows } = await q.query<{ currency: string; date: string }>(
    `SELECT DISTINCT currency::text AS currency, to_char(occurred_on, 'YYYY-MM-DD') AS date
       FROM transactions WHERE household_id = $1 AND currency <> $2`,
    [householdId, conversion.reportingCurrency],
  );
  const converted = await conversion.totals.each(
    rows.map((r) => ({ amount: Money.of(RATE_UNITS, r.currency), date: r.date })),
    conversion.reportingCurrency,
    { today: conversion.today },
  );
  const factors: Record<string, string> = {};
  rows.forEach((r, i) => {
    const c = converted[i]!;
    if (c.amount !== null) factors[`${r.currency}|${r.date}`] = c.amount.toJSON().amount;
  });
  return (first) => ({
    sql: `CASE WHEN currency = $${first + 1}::text THEN amount
               ELSE amount * (($${first}::jsonb ->> (currency || '|' || to_char(occurred_on, 'YYYY-MM-DD')))::numeric)
                    / ${RATE_UNITS}::numeric END`,
    params: [JSON.stringify(factors), conversion.reportingCurrency],
  });
}
