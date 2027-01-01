// ENG-05@engine FR 3: which currencies a table shows where nothing proves one, and the order of its currency question by
// them. The levels: the sum's own columns, then the lines around the table, then the sheet's name. An order only.
import { headerKind, mentionOf, type Mention } from "../../domain/engine/currency/mention.ts";
import { offeredFirst } from "../../domain/engine/currency/visible.ts";
import { COUNTRY_CURRENCY } from "../../domain/engine/currency/words.ts";
import { besideOf } from "../../domain/engine/search/roles.ts";
import type { FoundTable } from "../../domain/engine/table/find.ts";
import { sumColumnsOf } from "./header-currencies.ts";
import type { EngineOpenField, EngineTable, EngineVariant } from "./types.ts";

/** What of a table of the reading says which columns are the sum's. */
export type ColumnsOfTable = Pick<EngineTable, "firstRecord" | "columns" | "roles">;

export interface Shown {
  readonly cells: readonly (readonly string[])[];
  readonly found: FoundTable;
  readonly table: ColumnsOfTable;
  readonly open: readonly EngineOpenField[];
  /** The records above and below the table, outside every table. */
  readonly around: readonly number[];
  readonly sheet: string;
  /** The texts of a column's number formats, in a book. */
  readonly formatTexts?: (column: number) => readonly string[];
  readonly chosen: string | null;
  readonly country: string | null;
}

/** The sum's columns that speak of the account's money, and the balance. A purchase's money is not the account's. */
function ownColumns({ table, open }: Shown): readonly number[] {
  const sums = sumColumnsOf(table, open);
  const kindOf = (column: number) => headerKind(table.columns[column]?.header ?? "");
  // Many banks head their only sum column as a purchase's: so it is one only beside a column of the account's money.
  const another =
    table.columns.some(
      ({ column, header }) =>
        !sums.includes(column) && ["account", "converted"].includes(headerKind(header ?? "") ?? ""),
    ) || sums.some((column) => kindOf(column) === "account");
  const own = sums.filter((column) => {
    const kind = kindOf(column);
    return kind !== "original" && kind !== "converted" && !(kind === "purchase" && another);
  });
  const balance = table.roles.balance;
  return typeof balance === "number" ? [...new Set([...own, balance])] : own;
}

export function currencyOrderOf(shown: Shown): readonly string[] {
  const { cells, found, table, chosen, country } = shown;
  const own = ownColumns(shown);
  // Cells of one column mostly print one thing beside the number: each is looked up once.
  const beside = new Set<string>();
  for (let record = found.firstRecord; record <= found.lastRecord; record++) {
    for (const column of own) {
      const text = besideOf(cells[record]?.[column] ?? "");
      if (text !== null) beside.add(text);
    }
  }
  const columns: Mention[] = [
    ...own.map((column) => mentionOf(table.columns[column]?.header ?? "", "header")),
    ...[...beside].map((text) => mentionOf(text, "cell")),
    ...own.flatMap((column) => shown.formatTexts?.(column) ?? []).map((text) => mentionOf(text, "cell")),
  ];
  const lines = shown.around.map((record) => mentionOf(cells[record]!.join(" "), "order"));
  return offeredFirst(
    [columns, lines, [mentionOf(shown.sheet, "order")]],
    [chosen, country === null ? null : (COUNTRY_CURRENCY[country] ?? null)],
  );
}

const codeOf = (variant: EngineVariant, table: number): string | null => {
  const choice = variant.answers.tables?.[String(table)]?.currency;
  return choice?.kind === "one" ? choice.code : null;
};

/**
 * The currency question with what the file shows first. Only the codes change places: «each row its own» keeps its place.
 * A single shown code the question does not offer is added where `adding`. No question appears or goes.
 */
function orderedCurrencyField(
  field: EngineOpenField,
  order: readonly string[],
  adding: boolean,
): EngineOpenField {
  const table = field.table;
  if (table === null) return field;
  const codes = field.variants.filter((variant) => codeOf(variant, table) !== null);
  const like = codes[0];
  if (!like) return field;
  const [sole] = order;
  const offered = new Set(codes.map((variant) => codeOf(variant, table)));
  // A code offered twice settles more than the currency: a copy of one of its variants would hide the other.
  if (adding && order.length === 1 && !offered.has(sole!) && offered.size === codes.length) {
    const answers = like.answers.tables![String(table)]!;
    // The same rows in another money (ENG-08@engine FR 2): a variant without them reads as «the row cannot be read».
    const reads = like.reads?.map((read) => read && { ...(read as object), currency: sole });
    codes.push({
      answers: { tables: { [table]: { ...answers, currency: { kind: "one", code: sole! } } } },
      ...(reads && { reads }),
    });
  }
  const rank = (variant: EngineVariant) => {
    const at = order.indexOf(codeOf(variant, table)!);
    return at < 0 ? order.length : at;
  };
  // A stable sort: the codes the file does not show keep their order among themselves.
  codes.sort((a, b) => rank(a) - rank(b));
  let next = 0;
  const variants = field.variants.map((variant) =>
    codeOf(variant, table) === null ? variant : codes[next++]!,
  );
  return { ...field, variants: [...variants, ...codes.slice(next)] };
}

/**
 * The open fields of one table, its currency question ordered. Where whole readings of a row settle several fields, those
 * fields share one list and are asked as one question (ENG-08@engine FR 2): each takes the new order of that list, and
 * nothing is added to it.
 */
export function orderedFields(
  fields: readonly EngineOpenField[],
  order: readonly string[],
): readonly EngineOpenField[] {
  const currency = fields.find((field) => field.field === "currency");
  if (!currency || order.length === 0) return fields;
  const listOf = ({ variants }: EngineOpenField) => JSON.stringify(variants.map(({ answers }) => answers));
  const list = listOf(currency);
  const sharing = fields.filter(
    (field) => field !== currency && field.table === currency.table && listOf(field) === list,
  );
  const ordered = orderedCurrencyField(currency, order, sharing.length === 0);
  return fields.map((field) => {
    if (field === currency) return ordered;
    return sharing.includes(field) ? { ...field, variants: ordered.variants } : field;
  });
}
