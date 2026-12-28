// ENG-09@engine FR 10, IMP-07@engine FR 1, IMP-10@engine FR 1: templates only order the variants of the card's open
// fields. A variant a template names goes first and says from which; none is chosen, added or dropped. Pure.
import { alignName, type OrderingTemplate, type Recall, type Recalled } from "../../import-recipes/index.ts";
import type { EngineAnswers, EngineOpenField, EngineReading, EngineTable } from "../../file-parsers/index.ts";
import { hintOf } from "./account-memory.ts";

export type FromTemplate = OrderingTemplate["from"];
export type OrderedVariant = EngineOpenField["variants"][number] & { readonly from?: FromTemplate };

type Rule = NonNullable<OrderingTemplate["recipe"]["columns"]>[number];

/**
 * The table's column (from 1) a template's column stands for: by its header where both name one, by position in a file
 * with no header, or in the very same format when the names do not tell. Null — not known.
 */
function columnOf(rule: Rule, template: OrderingTemplate, table: EngineTable): number | null {
  const at = (column: number) => (table.columns.some((c) => c.column === column - 1) ? column : null);
  const headed = table.columns.some((c) => alignName(c.header) !== null);
  if (!headed) return at(rule.column);
  const name = alignName(rule.header ?? template.header?.[rule.column - 1] ?? null);
  const named = name === null ? [] : table.columns.filter((c) => alignName(c.header) === name);
  if (named.length === 1) return named[0]!.column + 1;
  if (named.some((c) => c.column === rule.column - 1)) return rule.column;
  return template.sameFormat && named.length === 0 ? at(rule.column) : null;
}

/** The state words an open field asks about that the template skips the rows of, as the file prints them. */
function skipped(open: EngineOpenField, key: string, words: ReadonlySet<string>): string[] {
  return open.variants.flatMap(({ answers }) =>
    (answers.tables?.[key]?.states ?? []).map((s) => s.value).filter((value) => words.has(foldWord(value))),
  );
}
const foldWord = (word: string) => word.trim().toLocaleLowerCase("uk");

/**
 * What a template says of a table, but for its state words, in the shape account memory offers answers in; what it does
 * not say is absent.
 */
function recallOfTemplate(template: OrderingTemplate, table: EngineTable): Recall {
  const { file, columns = [], dates, numbers, sign, currency } = template.recipe;
  const found: Record<string, Recalled> = {};
  const put = (name: string, value: unknown, at: number[] = []) => {
    found[name] = { ground: "person", value, columns: at };
  };
  const column = (role: Rule["role"]) => {
    const rules = columns.filter((c) => c.role === role);
    return rules.length === 1 ? columnOf(rules[0]!, template, table) : null;
  };
  if (file?.encoding && file.encoding !== "auto") put("encoding", file.encoding);
  if (file?.delimiter && file.delimiter !== "auto") put("delimiter", file.delimiter);
  if (dates?.order) put("dateOrder", dates.order);
  const date = column("date");
  if (date !== null) put("primaryDate", null, [date]);
  if (numbers?.decimalSeparator) put("number", numbers.decimalSeparator === "," ? "comma" : "dot");
  const [amount, debit, credit] = [column("amount"), column("debit"), column("credit")];
  if (amount !== null) put("amount", "single", [amount]);
  else if (debit !== null && credit !== null) put("amount", "debit-credit", [debit, credit]);
  const balance = column("balance");
  if (balance !== null) put("balance", "printed", [balance]);
  if (sign?.mode === "as-printed") put("direction", { rule: "as-marked" });
  if (sign?.mode === "invert") put("direction", { rule: "reversed" });
  // A fixed currency is a variant to put first, never an answer (IMP-07 AC 7).
  if (currency?.mode === "fixed" && currency.code) put("currency", { kind: "one", code: currency.code });
  if (currency?.mode === "column") put("currency", { kind: "by-row", rest: null });
  return found;
}

/** What an answer says, one text for each value and for each item of its lists: one answer gives another by these. */
function sayings({ tables = {}, ...file }: EngineAnswers): string[] {
  const of = (table: string | null, own: object) =>
    Object.entries(own).flatMap(([key, value]) =>
      (key === "states" || key === "direction") && Array.isArray(value)
        ? value.map((item: unknown) => JSON.stringify([table, key, item]))
        : [JSON.stringify([table, key, value])],
    );
  return [...of(null, file), ...Object.entries(tables).flatMap(([table, own]) => of(table, own))];
}

/**
 * What an answer says of the keys a template may speak of too, one text for each. The roles are told apart by column.
 * The sign rule and the state words are given word by word, so another word contradicts nothing.
 */
function spoken(answers: EngineAnswers, table: number): [key: string, value: string][] {
  const own = answers.tables?.[String(table)];
  const roles = own?.roles;
  const read =
    roles && typeof roles.amount === "number" ? [roles.amount] : roles && Object.values(roles.amount);
  const values = {
    encoding: answers.encoding,
    delimiter: answers.delimiter,
    number: own?.number,
    dateOrder: own?.dateOrder,
    primaryDate: own?.primaryDate,
    currency: own?.currency,
    amount: read?.map((column) => column + 1),
    balance: roles && (roles.balance === null ? [] : [roles.balance + 1]),
  };
  return Object.entries(values).flatMap(([key, value]) =>
    value === undefined ? [] : [[key, JSON.stringify(value)]],
  );
}

/** The same keys as a template says them: the columns of a role, the place of the date, else the value itself. */
function claimsOf(recall: Recall): [key: string, value: string][] {
  return Object.entries(recall).flatMap(([key, found]) => {
    if (!found || "empty" in found || key === "direction") return [];
    const { value, columns } = found;
    const said =
      key === "amount" || key === "balance" ? columns : key === "primaryDate" ? columns[0]! - 1 : value;
    return [[key, JSON.stringify(said)]];
  });
}

/** What a template says of the open fields of one table, taken from what the fields offer themselves. */
function saidOf(
  template: OrderingTemplate,
  table: EngineTable,
  fields: readonly EngineOpenField[],
): { readonly said: Set<string>; readonly claims: [key: string, value: string][] } {
  const recall = recallOfTemplate(template, table);
  const words = new Set((template.recipe.filters?.skipStatuses ?? []).map(foldWord));
  const said = new Set(
    fields.flatMap((open) => {
      const skips = open.field === "state" ? skipped(open, String(table.firstRecord), words) : [];
      const states = {
        ground: "person",
        value: skips.map((value) => ({ value, meaning: "void" })),
        columns: [],
      };
      const hint = hintOf(
        open,
        table.firstRecord,
        skips.length > 0 ? ({ ...recall, states } as Recall) : recall,
      );
      return hint ? sayings(hint) : [];
    }),
  );
  return { said, claims: claimsOf(recall) };
}

/**
 * The open fields with the variants of `templates` (best first) moved to the front and named. One variant of the engine
 * may answer several fields at once, so a template puts first those that give all it says among the field's variants;
 * what every variant gives, or none does, tells them apart by nothing. A template that reads a field's key another way
 * than every variant of it contradicts the file, and puts nothing first there.
 */
export function orderByTemplates(
  open: EngineReading["open"],
  tables: readonly EngineTable[],
  templates: readonly OrderingTemplate[],
): (Omit<EngineOpenField, "variants"> & { readonly variants: readonly OrderedVariant[] })[] {
  if (templates.length === 0) return [...open];
  // By table, and what a template says of a table once: a hostile file holds tens of thousands of tables or of state
  // words, and this runs in the API's own process.
  const byRecord = new Map(tables.map((t) => [t.firstRecord, t]));
  const fieldsOf = new Map<number | null, EngineOpenField[]>();
  for (const field of open) {
    const listed = fieldsOf.get(field.table);
    if (listed) listed.push(field);
    else fieldsOf.set(field.table, [field]);
  }
  const known = new Map<number | null, readonly ReturnType<typeof saidOf>[]>();
  const saidIn = (at: number | null, table: EngineTable) => {
    const own = at === null ? [] : fieldsOf.get(at)!;
    const near = [...own, ...(fieldsOf.get(null) ?? [])];
    const said = known.get(at) ?? templates.map((template) => saidOf(template, table, near));
    known.set(at, said);
    return said;
  };
  return open.map((field) => {
    const table = field.table === null ? tables[0] : byRecord.get(field.table);
    // One variant or none has no order.
    if (!table || field.variants.length < 2) return field;
    const given = field.variants.map((variant) => new Set(sayings(variant.answers)));
    const offered = [...new Set(given.flatMap((own) => [...own]))].filter(
      (saying) => !given.every((own) => own.has(saying)),
    );
    const offers = new Map<string, Set<string>>();
    for (const { answers } of field.variants)
      for (const [key, value] of spoken(answers, table.firstRecord))
        offers.set(key, (offers.get(key) ?? new Set()).add(value));
    const first = new Map<EngineOpenField["variants"][number], FromTemplate>();
    saidIn(field.table, table).forEach(({ said, claims }, at) => {
      if (claims.some(([key, value]) => offers.get(key)?.has(value) === false)) return;
      const telling = offered.filter((saying) => said.has(saying));
      if (telling.length === 0) return;
      field.variants.forEach((variant, i) => {
        if (!first.has(variant) && telling.every((saying) => given[i]!.has(saying)))
          first.set(variant, templates[at]!.from);
      });
    });
    if (first.size === 0) return field;
    const named = [...first].map(([variant, from]) => ({ ...variant, from }));
    return { ...field, variants: [...named, ...field.variants.filter((v) => !first.has(v))] };
  });
}
