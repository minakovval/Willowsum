// What the file proves of a table, for account memory to store and compare (ENG-09@engine FR 2, FR 4, FR 12). Output
// only: it reads what the search has decided and moves nothing. When in doubt a thing is not told: a false look or a
// wrong proof would tell the person that their file changed.
import {
  allowsDirectionMark,
  isNoValue,
  parseDate,
  parseNumber,
  type ColumnRole,
  type SearchResult,
} from "../../domain/engine/index.ts";
import type { EngineFact, EngineFacts, EngineLook, EngineTableAnswers } from "./types.ts";

/** The part of a file's cells that the looks are read from. */
interface Source {
  readonly cells: readonly (readonly string[])[];
  /** A cell that holds a number whatever its text looks like. */
  readonly numeric: (record: number, column: number) => boolean;
  /** A cell of a book that holds a date as a value: it has no written order of day and month. */
  readonly dated?: (record: number, column: number) => boolean;
}

const NUMERIC_ROLES: ReadonlySet<ColumnRole> = new Set([
  "amount",
  "amount-in-currency",
  "debit",
  "credit",
  "balance",
  "fee",
  "price",
  "quantity",
]);
const TEXT_ROLES: ReadonlySet<ColumnRole> = new Set(["description", "state", "direction"]);
const SIGNED_ROLES: ReadonlySet<ColumnRole> = new Set(["amount", "debit", "credit", "balance"]);
const UNKNOWN: EngineLook = { type: null, dateOrder: null, decimalMark: null, signNotation: null };

type Notation = Exclude<EngineLook["signNotation"], null | "unsigned">;
type Basis = "proof" | "person";

const proven = (basis: string): basis is Basis => basis === "proof" || basis === "person";
const either = (...bases: readonly string[]): Basis => (bases.includes("person") ? "person" : "proof");

/** The signs one written number carries; a plus alone is none. */
function notationsOf(cell: string, allows: Parameters<typeof parseNumber>[1]): Notation[] {
  const parsed = parseNumber(cell, allows);
  if (!parsed) return [];
  const found: Notation[] = [];
  if (parsed.sign === "parentheses") found.push("parentheses");
  if (parsed.sign === "minus") {
    found.push(/[-\u2212][^0-9]*$/.test(cell) ? "trailing-minus" : "minus");
  }
  if ([parsed.before, parsed.after].some((text) => text !== "" && allowsDirectionMark(text, "after"))) {
    found.push("word");
  }
  return found;
}

function lookOf(source: Source, result: SearchResult, column: number): EngineLook {
  const rule = result.columns[column]!;
  const role = rule.value;
  const filled = result.dataRecords.filter((record) => !isNoValue(source.cells[record]![column] ?? ""));
  if (filled.length === 0) return UNKNOWN;
  const text = (record: number) => source.cells[record]![column]!;

  const at = result.dateColumns.indexOf(column);
  if (at >= 0) {
    if (!filled.every((record) => source.dated?.(record, column) || parseDate(text(record)))) return UNKNOWN;
    const order = result.dates!.columns[at]!.rule;
    // A date of a book is kept as a value: nobody wrote its day before its month.
    const written = !filled.some((record) => source.dated?.(record, column));
    const value = order.value;
    const told =
      written && proven(order.basis) && (value === "dmy" || value === "mdy" || value === "ymd")
        ? value
        : null;
    return { ...UNKNOWN, type: "date", dateOrder: told };
  }
  if (role && NUMERIC_ROLES.has(role) && proven(rule.basis)) {
    const number = result.numberColumns.get(column);
    const look: EngineLook = { ...UNKNOWN, type: "number" };
    // A number of a book has no written mark and no written sign.
    if (!number || number.excel || filled.some((record) => source.numeric(record, column))) return look;
    const mark = proven(number.rule.basis) ? number.rule.value : null;
    const signs = new Set(
      SIGNED_ROLES.has(role) ? filled.flatMap((record) => notationsOf(text(record), number.allows)) : [],
    );
    return {
      ...look,
      decimalMark: mark === "dot" ? "." : mark === "comma" ? "," : null,
      signNotation: signs.size === 1 ? [...signs][0]! : null,
    };
  }
  if (role && TEXT_ROLES.has(role) && filled.some((record) => /\p{L}/u.test(text(record)))) {
    return { ...UNKNOWN, type: "text" };
  }
  return UNKNOWN;
}

/** One value that all the columns telling one agree on; nothing where they differ. */
function agreed<V>(found: readonly { column: number; value: V | null; basis: string }[]) {
  const told = found.filter((entry) => entry.value !== null);
  if (told.length === 0 || told.some((entry) => entry.value !== told[0]!.value)) return undefined;
  return {
    value: told[0]!.value as V,
    basis: either(...told.map((entry) => entry.basis)),
    columns: told.map((entry) => entry.column),
  };
}

/** The amount columns, the outgoing one first; nothing unless the choice and their roles are proven. */
function amountOf(result: SearchResult): EngineFacts["amount"] {
  const { amount, chosenBy, columns } = result;
  if (amount === null || !chosenBy) return undefined;
  const chosen = typeof amount === "number" ? [amount] : [amount.out, amount.in];
  const roles: readonly ColumnRole[] = typeof amount === "number" ? ["amount"] : ["debit", "credit"];
  const found = roles.map((role) =>
    chosen.find((column) => columns[column]!.value === role && proven(columns[column]!.basis)),
  );
  if (found.some((column) => column === undefined)) return undefined;
  const at = found as number[];
  return {
    value: typeof amount === "number" ? "single" : "debit-credit",
    basis: either(chosenBy, ...at.map((column) => columns[column]!.basis)),
    columns: at,
  };
}

function balanceOf(result: SearchResult, amount: EngineFacts["amount"]): EngineFacts["balance"] {
  const { balance, chosenBy, columns, numberColumns } = result;
  if (!chosenBy) return undefined;
  if (balance !== null) {
    const rule = columns[balance]!;
    if (rule.value !== "balance" || !proven(rule.basis)) return undefined;
    return { value: "printed", basis: either(chosenBy, rule.basis), columns: [balance] };
  }
  // «No balance»: a person said so, or the table has no other column of figures that could be one.
  if (!amount || (chosenBy !== "person" && numberColumns.size > amount.columns.length)) return undefined;
  return { value: "none", basis: chosenBy, columns: [] };
}

function primaryOf(result: SearchResult): EngineFacts["primaryDate"] {
  const primary = result.dates?.primary;
  if (result.dateColumns.length < 2 || !primary) return undefined;
  if (primary.because === "same-in-all-rows") return { undistinguished: true };
  if (primary.basis !== "person" || primary.value === null) return undefined;
  return { value: null, basis: "person", columns: [result.dateColumns[Number(primary.value)]!] };
}

function directionOf(result: SearchResult, amount: EngineFacts["amount"]): EngineFacts["direction"] {
  const rule = result.direction?.rule;
  const kind = result.direction?.kind;
  if (!amount || !rule || !proven(rule.basis)) return undefined;
  if (rule.value !== "as-marked" && rule.value !== "reversed") return undefined;
  // A pair read the other way round is no rule of the vocabulary; words of a type column are content.
  if (kind === "columns" ? rule.value !== "as-marked" : kind !== "sign" && kind !== "mark") return undefined;
  return {
    value: { rule: kind === "columns" ? "columns" : rule.value },
    basis: rule.basis,
    columns: amount.columns,
  };
}

function feeOf(result: SearchResult, kept: EngineTableAnswers): EngineFacts["fee"] {
  const { feeIncluded, chosenBy, columns } = result;
  if (feeIncluded === null || !chosenBy) return undefined;
  const fees = columns.flatMap((rule, column) => (rule.value === "fee" ? [column] : []));
  if (fees.length !== 1) return undefined;
  const answered = kept.feeIncluded !== undefined;
  // Unanswered, only a balance chain tells whether the fee is in the amount.
  if (!answered && (result.balance === null || result.chain !== "holds")) return undefined;
  return {
    value: feeIncluded ? "included" : "separate",
    basis: answered ? "person" : "proof",
    columns: fees,
  };
}

export function factsOf(
  source: Source,
  result: SearchResult,
  kept: EngineTableAnswers,
): { readonly looks: readonly EngineLook[]; readonly facts: EngineFacts } {
  const looks = result.columns.map((_, column) => lookOf(source, result, column));
  const amount = amountOf(result);
  const dateOrder = agreed(
    result.dateColumns.map((column, at) => ({
      column,
      value: looks[column]!.dateOrder,
      basis: result.dates!.columns[at]!.rule.basis,
    })),
  );
  const number = agreed(
    looks.map((look, column) => ({
      column,
      value: look.decimalMark,
      basis: result.numberColumns.get(column)?.rule.basis ?? "open",
    })),
  );
  const entries: { [K in keyof EngineFacts]-?: EngineFacts[K] | undefined } = {
    amount,
    balance: balanceOf(result, amount),
    dateOrder: dateOrder as EngineFact<"dmy" | "mdy" | "ymd"> | undefined,
    primaryDate: primaryOf(result),
    number,
    direction: directionOf(result, amount),
    fee: feeOf(result, kept),
  };
  return {
    looks,
    facts: Object.fromEntries(Object.entries(entries).filter(([, fact]) => fact !== undefined)),
  };
}
