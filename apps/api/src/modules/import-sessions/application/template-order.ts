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

/** A state word as the file prints it, where the template skips its rows. */
function skipped(open: EngineOpenField, key: string, skip: readonly string[]): string[] {
  const fold = (word: string) => word.trim().toLocaleLowerCase("uk");
  const words = new Set(skip.map(fold));
  return open.variants.flatMap(({ answers }) =>
    (answers.tables?.[key]?.states ?? []).map((s) => s.value).filter((value) => words.has(fold(value))),
  );
}

/** What a template says of a table, in the shape account memory offers answers in; what it does not say is absent. */
export function recallOfTemplate(
  template: OrderingTemplate,
  table: EngineTable,
  open: EngineOpenField,
): Recall {
  const { file, columns = [], dates, numbers, sign, currency, filters } = template.recipe;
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
  if (numbers?.decimalSeparator) put("number", numbers.decimalSeparator);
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
  const skips = skipped(open, String(table.firstRecord), filters?.skipStatuses ?? []);
  if (skips.length > 0)
    put(
      "states",
      skips.map((value) => ({ value, meaning: "void" })),
    );
  return found;
}

/** Whether a variant gives the answer: every value of the hint, and every item of its lists. */
function gives(variant: EngineAnswers, hint: EngineAnswers): boolean {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const within = (own: object | undefined, wanted: object) =>
    Object.entries(wanted).every(([key, value]) => {
      const have = (own as Record<string, unknown> | undefined)?.[key];
      if (key !== "states" && key !== "direction") return same(have, value);
      const list = (have ?? []) as unknown[];
      return (value as unknown[]).every((item) => list.some((one) => same(one, item)));
    });
  const { tables = {}, ...file } = hint;
  return (
    within(variant, file) && Object.entries(tables).every(([t, own]) => within(variant.tables?.[t], own))
  );
}

/**
 * The open fields with the variants of `templates` (best first) moved to the front and named. One variant of the engine
 * may answer several fields at once, so a template puts first those that give all it says among the field's variants;
 * what every variant gives, or none does, tells them apart by nothing.
 */
export function orderByTemplates(
  open: EngineReading["open"],
  tables: readonly EngineTable[],
  templates: readonly OrderingTemplate[],
): (Omit<EngineOpenField, "variants"> & { readonly variants: readonly OrderedVariant[] })[] {
  if (templates.length === 0) return [...open];
  // By table: a hostile file holds tens of thousands of them, and this runs in the API.
  const byRecord = new Map(tables.map((t) => [t.firstRecord, t]));
  const fieldsOf = new Map<number | null, EngineOpenField[]>();
  for (const field of open) {
    const listed = fieldsOf.get(field.table);
    if (listed) listed.push(field);
    else fieldsOf.set(field.table, [field]);
  }
  return open.map((field) => {
    const table = field.table === null ? tables[0] : byRecord.get(field.table);
    if (!table) return field;
    const ofFile = field.table === null ? [] : (fieldsOf.get(null) ?? []);
    const near = [...fieldsOf.get(field.table)!, ...ofFile];
    const first = new Map<EngineOpenField["variants"][number], FromTemplate>();
    for (const template of templates) {
      const said = near.flatMap((o) => {
        const hint = hintOf(o, table.firstRecord, recallOfTemplate(template, table, o));
        return hint && field.variants.some((v) => gives(v.answers, hint)) ? [hint] : [];
      });
      const telling = said.filter((hint) => !field.variants.every((v) => gives(v.answers, hint)));
      if (telling.length === 0) continue;
      for (const variant of field.variants)
        if (!first.has(variant) && telling.every((hint) => gives(variant.answers, hint)))
          first.set(variant, template.from);
    }
    if (first.size === 0) return field;
    const named = [...first].map(([variant, from]) => ({ ...variant, from }));
    return { ...field, variants: [...named, ...field.variants.filter((v) => !first.has(v))] };
  });
}
