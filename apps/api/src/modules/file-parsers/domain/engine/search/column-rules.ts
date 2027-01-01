// The role of every column with its basis and the rejected roles (ENG-06 FR 7), from what the search has settled.
import { columnFacts, type ColumnFacts, type ColumnRole } from "../facts/columns.ts";
import { makeRule, type Because, type Rule } from "../facts/rule.ts";
import { columnsOfAmount, type AmountColumns, type ColumnIndex, type Enumeration } from "./enumerate.ts";
import { rolesOfHeader } from "../words/roles.ts";
import type { Figure, Table } from "./roles.ts";

export interface Settled {
  /** Null while the amount is open. */
  readonly amount: AmountColumns | null;
  /** `undefined` while the balance is open; null when there is none. */
  readonly balance: ColumnIndex | null | undefined;
  /** `strong`: the columns stand, but no numbers of the file proved them. */
  readonly basis: "proof" | "strong" | "person";
  /** What proved the amount column, where it is not the balance chain. */
  readonly because?: Because;
  /** The sides of a pair; null while the direction does not tell them. */
  readonly sides: readonly ("debit" | "credit" | null)[];
  /** What decided the sides, not the columns: a person's columns may have proven sides and the reverse. */
  readonly sidesBy: "proof" | "person";
  /** The main date column; null while it is open. */
  readonly date: { readonly column: number; readonly basis: "proof" | "person" } | null;
}

const fact = (
  basis: Rule["basis"],
  value: ColumnRole | null,
  because: Because,
  more: { rejected?: readonly ColumnRole[]; alive?: readonly ColumnRole[] } = {},
): Rule<ColumnRole> =>
  makeRule<ColumnRole>({
    field: "role",
    value,
    basis,
    because,
    alive: more.alive ?? [],
    rejected: (more.rejected ?? []).map((role) => ({ value: role, because })),
  });

const open = (alive: readonly ColumnRole[]) => fact("open", null, "no-proof", { alive });

function figureRule(figure: Figure, settled: Settled, found: Enumeration): Rule<ColumnRole> {
  const { amount, balance, basis } = settled;
  const because: Because =
    basis === "person"
      ? "person-answer"
      : basis === "strong"
        ? "cell-shape"
        : (settled.because ?? "balance-chain");
  const { column } = figure;
  if (amount !== null) {
    const at = columnsOfAmount(amount).indexOf(column);
    if (at >= 0) {
      if (typeof amount === "number") return fact(basis, "amount", because);
      const side = settled.sides[at];
      if (!side) return open(["debit", "credit"]);
      return fact(settled.sidesBy, side, settled.sidesBy === "person" ? "person-answer" : "balance-chain");
    }
  }
  if (balance === column) return fact(basis, "balance", because);
  if (figure.excluded === "row-number") return fact("strong", "row-number", "row-counter");
  if (figure.excluded === "quantity") return fact("strong", "quantity", "same-in-all-rows");
  if (figure.sameAs !== column) return fact("strong", "unused", "same-in-all-rows");
  const roles: ColumnRole[] = [];
  if (amount === null && found.amounts.includes(column)) roles.push("amount");
  if (
    amount === null &&
    found.amounts.some((a) => typeof a !== "number" && columnsOfAmount(a).includes(column))
  ) {
    roles.push("debit", "credit");
  }
  if (balance === undefined && found.balances.includes(column)) roles.push("balance");
  if (roles.length > 0) return open([...roles, "unused"]);
  return fact(basis, "unused", because, { rejected: ["amount", "balance"] });
}

/** What a header names that is no description of an operation. */
const NOT_DESCRIPTIONS = ["account", "card", "reference", "state", "type", "counterparty"] as const;

/**
 * The role shown for each text column (ENG-06 FR 7): the header's where it names something else than a description, and
 * a description otherwise. Only the role: the search reads the text of every one of them into the operation.
 */
function textRules({ texts, headers, stateColumns }: Table): ReadonlyMap<number, Rule<ColumnRole>> {
  const description = fact("strong", "description", "cell-shape");
  const rules = new Map(texts.map((column) => [column, description]));
  const counterparties: number[] = [];
  for (const column of texts) {
    const roles = new Set(rolesOfHeader(headers[column]!).map((match) => match.role));
    if (roles.has("counterparty")) counterparties.push(column);
    const state = stateColumns.includes(column);
    if (roles.has("description") || !(state || NOT_DESCRIPTIONS.some((role) => roles.has(role)))) continue;
    const role = roles.has("account") ? "account" : state ? "state" : "unused";
    rules.set(column, fact("strong", role, "header-word"));
  }
  // One column at least tells what the operation was.
  if (texts.length > 0 && [...rules.values()].every((rule) => rule.value !== "description")) {
    rules.set(counterparties[0] ?? texts[0]!, description);
  }
  return rules;
}

export function columnRules(
  table: Table,
  settled: Settled,
  found: Enumeration,
  columns: number,
): ColumnFacts {
  const texts = textRules(table);
  const rules = Array.from({ length: columns }, (_, column): Rule<ColumnRole> => {
    const figure = table.figures.get(column);
    const taken = settled.amount !== null && columnsOfAmount(settled.amount).includes(column);
    if (table.fees.includes(column) && !taken) return fact("strong", "fee", "header-word");
    if (figure) return figureRule(figure, settled, found);
    if (table.dates.includes(column)) {
      const { date } = settled;
      if (!date) return open(["date", "posting-date"]);
      const role = date.column === column ? "date" : "posting-date";
      const reason = date.column === column ? "cell-shape" : "second-date-column";
      return fact(date.basis, role, date.basis === "person" ? "person-answer" : reason);
    }
    if (table.marks === column) return fact("strong", "direction", "direction-word");
    if (table.currencies.includes(column)) return fact("strong", "currency", "cell-shape");
    return texts.get(column) ?? fact("strong", "unused", "cell-shape");
  });
  return columnFacts(
    columns,
    rules.map((rule, column) => ({ column, rule })),
  );
}
