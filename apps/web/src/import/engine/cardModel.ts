import {
  formatDate,
  formatMoney,
  formatNumber,
  translate,
  type Locale,
  type MessageKey,
} from "@willowsum/i18n";
import type { Answers, OpenField, Read, Reading, Remembered } from "./readingApi.ts";

/** ENG-08@engine FR 1–3, FR 8; IMP-08@engine FR 3: a file's confirmation card. Pure; money stays text.
 * No text names an encoding, a format, a role, a column letter or a field code. */
export interface Segment {
  readonly text: string;
  readonly strong?: boolean;
  /** Words of the file: their direction is their own (ENG-08@engine FR 15). */
  readonly bdi?: boolean;
}
export type Sentence = readonly Segment[];

export interface Option {
  readonly answers: Answers;
  /** One sentence per example row the variants differ on (ENG-08@engine EC 6). */
  readonly lines: readonly Sentence[];
  /** The sentences as one text: no two options of a field have the same. */
  readonly label: string;
}

export interface CardField {
  /** `row` for the joint choice of whole rows, else the table and the field. */
  readonly key: string;
  readonly heading: string;
  readonly options: readonly Option[];
  /** ENG-08@engine FR 8, AC 2: the memory's answer; the field stays open, and `conflict` fills nothing. */
  readonly remembered: {
    readonly mark: Mark;
    readonly answers: Answers;
    readonly lines: readonly Sentence[];
  } | null;
  readonly reopened: boolean;
  /** A field with no variants: the sentence and where to go. */
  readonly note: { readonly to: "accounts" | "rules"; readonly text: string } | null;
}

type Mark = Remembered["fields"][number]["mark"];

export interface CardModel {
  readonly joint: boolean;
  readonly fields: readonly CardField[];
  /** IMP-08@engine FR 3: how many questions this card adds to the title of the step. */
  readonly questions: number;
  /** How many rows of the file an answer affects. */
  readonly rows: number;
  /** The rows of the file the sentences are about, as the review and the original number them. */
  readonly examples: readonly number[];
}

export interface CardContext {
  readonly locale: Locale;
  /** The file's currency where a read names none. */
  readonly currency: string | null;
  /** The fields the parse says are to be asked here (`checks.engine.open`). */
  readonly asked: readonly { readonly field: string; readonly table: number | null }[];
  /** `${table}:${field}` of the fields an answer opened again (ENG-08@engine FR 7). */
  readonly reopened: ReadonlySet<string>;
}

export const fieldKey = (f: { readonly table: number | null; readonly field: string }): string =>
  `${f.table ?? ""}:${f.field}`;

/** More whole readings than this are never offered as rows (ENG-08@engine FR 2). */
const MAX_ROW_VARIANTS = 4;

type Words = (key: string, params?: Record<string, string | number>) => string;
type Part = "date" | "desc" | "flow" | "money" | "fee" | "original" | "account" | "balance";

const HEADINGS: ReadonlySet<string> = new Set(
  `date-order year old-year primary-date number amount direction row-amount currency row-currency account-currency
  money-or-debt fee state record-class amount-role debited delimiter encoding accounts-split owner`.split(
    /\s+/,
  ),
);

const money = (locale: Locale, value: string, currency: string | null): string => {
  // A sum the server masked (a number that may be a card's) is said as it came.
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  if (!currency) return formatNumber(locale, value);
  // ENG-05@engine FR 5: decimals beyond the currency's («1,234 €», «1,25 ¥») are shown, not rounded away.
  const digits = value.split(".")[1]?.length ?? 0;
  const own = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions();
  return formatMoney(locale, value, currency, digits > own.maximumFractionDigits! ? { digits } : {});
};

const currencyOf = (read: Read, ctx: CardContext) => read.currency ?? ctx.currency;

/** The words of one reading of one row, by part; a part the reading has nothing for is absent. */
function partsOf(read: Read, text: string | null, ctx: CardContext, w: Words): Map<Part, Sentence> {
  const out = new Map<Part, Sentence>();
  const currency = currencyOf(read, ctx);
  if (read.date) out.set("date", [{ text: formatDate(ctx.locale, read.date), strong: true }]);
  if (text) out.set("desc", [{ text, bdi: true }]);
  if (read.magnitude !== null) {
    const sum = { text: money(ctx.locale, read.magnitude, currency), strong: true };
    out.set("money", [sum]);
    out.set(
      "flow",
      read.amount === null
        ? [sum]
        : [{ text: `${w(read.amount.startsWith("-") ? "flow.out" : "flow.in")} ` }, sum],
    );
  }
  if (read.fee !== null)
    out.set("fee", [{ text: w("part.fee", { sum: money(ctx.locale, read.fee, currency) }) }]);
  if (read.original)
    out.set("original", [
      { text: w("part.original", { sum: money(ctx.locale, read.original.amount, read.original.currency) }) },
    ]);
  if (currency)
    out.set("account", [
      { text: currency === "EUR" ? w("part.accountEur") : w("part.account", { currency }) },
    ]);
  if (read.balance !== null)
    out.set("balance", [{ text: w("part.balance", { sum: money(ctx.locale, read.balance, currency) }) }]);
  return out;
}

const textOf = (s: Sentence): string => s.map((x) => x.text).join("");

const joined = (parts: readonly Sentence[]): Sentence =>
  parts.flatMap((p, i) => (i === 0 ? p : [{ text: ", " }, ...p]));

/** What an answer says in words, for a variant no row shows. */
function answerWords(
  answers: Answers,
  at: number,
  reading: Reading,
  ctx: CardContext,
  w: Words,
  unworded = w("answer.variant", { n: at + 1 }),
): string {
  if (answers.oldYear !== undefined) {
    const year = [answers.oldYear].flat().at(-1)!;
    return w("answer.oldYear", { year });
  }
  for (const [table, a] of Object.entries(answers.tables ?? {})) {
    const header = (column: number) =>
      reading.tables.find((t) => String(t.firstRecord) === table)?.columns.find((c) => c.column === column)
        ?.header;
    if (a.dateOrder === "dmy" || a.dateOrder === "mdy") return w(`answer.${a.dateOrder}`);
    if (a.primaryDate !== undefined) {
      const name = header(a.primaryDate);
      return name ? w("answer.column", { name }) : w("answer.date", { n: at + 1 });
    }
    if (a.number === "comma" || a.number === "dot") return w(`answer.${a.number}`);
    const sign = a.direction?.find((d) => d.field === "table")?.value;
    if (sign === "as-marked" || sign === "reversed") return w(`answer.${sign}`);
    if (a.currency?.kind === "one" && a.currency.code)
      return w("answer.oneCurrency", { code: a.currency.code });
    if (a.currency?.kind === "by-row")
      return w("answer.byRow", { rest: a.currency.rest ?? ctx.currency ?? "" });
    if (a.moneyOrDebt === "money" || a.moneyOrDebt === "debt") return w(`answer.${a.moneyOrDebt}`);
    const state = a.states?.at(-1);
    if (state && ["passed", "pending", "void"].includes(state.meaning))
      return w(`answer.state.${state.meaning}`);
    const kind = a.recordClasses?.at(-1)?.value;
    if (kind === "operation" || kind === "total" || kind === "balance") return w(`answer.class.${kind}`);
  }
  return unworded;
}

/** The same answers, whatever the order of their keys. */
function sameAnswers(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => k in y && sameAnswers(x[k], y[k]));
}

/** Whether `all` carries everything `part` says: a variant also carries the answers given before. */
function holds(all: unknown, part: unknown): boolean {
  if (Array.isArray(part)) return Array.isArray(all) && part.every((p) => all.some((a) => sameAnswers(a, p)));
  if (!part || typeof part !== "object" || !all || typeof all !== "object") return all === part;
  return Object.entries(part).every(([k, v]) => holds((all as Record<string, unknown>)[k], v));
}

/** Of several marks of one card field the one that asks the most of the person. */
const MARKS: readonly Mark[] = ["conflict", "format-changed", "as-previous"];

/** The memory's answer: the joint row needs every field remembered; one conflict leaves it unfilled. */
function rememberedOf(
  fields: readonly OpenField[],
  options: readonly Option[],
  reading: Reading,
  ctx: CardContext,
  w: Words,
): CardField["remembered"] {
  const found = fields.map((f) =>
    reading.remembered?.find((r) => r.table === f.table)?.fields.find((x) => x.field === f.field),
  );
  const known = found.filter((x) => x !== undefined);
  const mark = MARKS.find((m) => known.some((x) => x.mark === m));
  if (!mark || (mark !== "conflict" && known.length < fields.length)) return null;
  const answers = mergedAnswers(known.map((x) => x.answers));
  const [variant, another] = options.filter((o) => holds(o.answers, answers));
  if (variant && !another) return { mark, answers, lines: variant.lines };
  const words = known.map((x) => answerWords(x.answers, 0, reading, ctx, w, w("answer.remembered")));
  return { mark, answers, lines: [[{ text: [...new Set(words)].join(", ") }]] };
}

/** A variant's answers without those every variant of the field carries: they were given before. */
function ownAnswers(variants: OpenField["variants"], at: number): Answers {
  const mine = variants[at]!.answers;
  if (variants.length < 2 || !mine.tables) return mine;
  const tables = Object.entries(mine.tables).map(([key, table]) => {
    const all = variants.map((v) => ({ ...v.answers.tables?.[key] }) as Record<string, unknown>);
    const own = Object.entries(table).filter(([name, x]) => !all.every((a) => sameAnswers(a[name], x)));
    return [key, Object.fromEntries(own)];
  });
  return { ...mine, tables: Object.fromEntries(tables) };
}

/** Adds what tells apart the options whose words came out equal; the number of the option is the last resort. */
function distinct(
  options: readonly { answers: Answers; lines: Sentence[] }[],
  fallbacks: readonly ((at: number) => Sentence | null)[],
  w: Words,
): Option[] {
  const out = options.map((o) => ({ ...o, lines: [...o.lines] }));
  const label = (o: { lines: readonly Sentence[] }) => o.lines.map(textOf).join("; ");
  const clashing = () => {
    const seen = new Map<string, number>();
    for (const o of out) seen.set(label(o), (seen.get(label(o)) ?? 0) + 1);
    return out.flatMap((o, i) => (seen.get(label(o))! > 1 || label(o) === "" ? [i] : []));
  };
  const last = (at: number): Sentence => [{ text: w("answer.variant", { n: at + 1 }) }];
  for (const more of [...fallbacks, last]) {
    for (const i of clashing()) {
      const add = more(i);
      if (!add) continue;
      const lines = out[i]!.lines;
      const head = lines[0] ?? [];
      lines[0] = head.length === 0 ? add : [...head, { text: " (" }, ...add, { text: ")" }];
    }
  }
  return out.map((o) => ({ ...o, label: label(o) }));
}

/** The records the variants show, in the order of their reads. */
function recordsOf(field: OpenField): number[] {
  const seen = new Set<number>();
  for (const v of field.variants) for (const r of v.reads ?? []) if (r) seen.add(r.record);
  return [...seen];
}

function optionsOf(field: OpenField, whole: boolean, reading: Reading, ctx: CardContext, w: Words): Option[] {
  const records = recordsOf(field);
  const lineOf = new Map(reading.lines.map((l) => [l.record, l]));
  const shown = field.variants.map((v) =>
    records.map((record) => {
      const read = v.reads?.find((r) => r?.record === record);
      return read ? partsOf(read, lineOf.get(record)?.text ?? null, ctx, w) : null;
    }),
  );
  const differs = (at: number, part: Part) =>
    new Set(shown.map((rows) => textOf(rows[at]?.get(part) ?? []))).size > 1;
  const chosen: Part[][] = records.map((_, at) => {
    if (whole) return ["date", "desc", "flow", "fee", "original", "account"];
    // «1,234 €» / «1 234,00 €» when only the number differs; «витрата…» / «надходження…» when the direction does.
    const direction =
      new Set(shown.map((r) => r[at]?.get("flow")?.[0]?.text)).size > 1 && differs(at, "flow");
    const parts: Part[] = [];
    if (differs(at, "date")) parts.push("date");
    if (direction) parts.push("flow");
    else if (differs(at, "money")) parts.push("money");
    for (const p of ["fee", "original"] as const) if (differs(at, p)) parts.push(p);
    return parts;
  });
  const options = field.variants.map((v, i) => ({
    answers: v.answers,
    lines: records.flatMap((_, at) => {
      const row = shown[i]![at];
      const parts = chosen[at]!;
      if (!whole && parts.length === 0) return [];
      if (!row) return [[{ text: w("answer.unread") }]];
      return [joined(parts.flatMap((p) => (row.has(p) ? [row.get(p)!] : [])))];
    }),
  }));
  return distinct(
    options,
    [
      (i) => shown[i]![0]?.get("balance") ?? null,
      (i) => [{ text: answerWords(ownAnswers(field.variants, i), i, reading, ctx, w) }],
    ],
    w,
  );
}

/** The one list of row readings every field with variants shares, so one tap closes all (ENG-08@engine AC 8). */
function sharedRows(fields: readonly OpenField[]): boolean {
  const [first] = fields;
  if (!first || first.variants.length < 2 || first.variants.length > MAX_ROW_VARIANTS) return false;
  if (!first.variants.every((v) => v.reads?.some((r) => r !== null))) return false;
  const list = (f: OpenField) => JSON.stringify(f.variants.map((v) => v.answers));
  return fields.every((f) => list(f) === list(first));
}

function headingOf(field: OpenField, w: Words): string {
  return w(`heading.${HEADINGS.has(field.field) ? field.field : "unknown"}`);
}

function noteOf(field: OpenField, locale: Locale, w: Words): NonNullable<CardField["note"]> {
  const c = field.contradiction;
  if (field.field === "account-currency" && c)
    return { to: "accounts", text: w("note.currency", { chosen: c.chosen, file: c.file.join(", ") }) };
  return { to: "rules", text: w("note.rules", { button: translate(locale, "importRules.open") }) };
}

function rowsAffected(fields: readonly OpenField[], reading: Reading): number {
  const all = reading.tables.reduce((n, t) => n + t.rows, 0);
  const of = (f: OpenField) => {
    const tables = f.tables ?? (f.table === null ? null : [f.table]);
    if (tables) return reading.tables.reduce((n, t) => n + (tables.includes(t.firstRecord) ? t.rows : 0), 0);
    return f.block === null ? all : (reading.blocks.find((b) => b.id === f.block)?.records ?? all);
  };
  return Math.max(0, ...fields.map(of));
}

/** The card of a file, or null: nothing of it is open that changes what is written (ENG-08@engine FR 1, AC 11). */
export function cardOf(reading: Reading, ctx: CardContext): CardModel | null {
  const w: Words = (key, params) => translate(ctx.locale, `importCard.${key}` as MessageKey, params);
  const asked = reading.open.filter(
    (f) => f.blocks && ctx.asked.some((a) => a.field === f.field && a.table === f.table),
  );
  // With the number unread the engine has no sum to offer yet: that question comes first, not a way out beside it.
  const numberAsked = (table: number | null) =>
    asked.some((f) => f.field === "number" && f.table === table && f.variants.length > 0);
  const open = asked.filter(
    (f) => !(f.field === "amount" && f.variants.length === 0 && f.unshown === 0 && numberAsked(f.table)),
  );
  if (open.length === 0) return null;
  const answerable = open.filter((f) => f.variants.length > 0);
  // A field no row shows (a state, «money or debt») is asked beside the joint row and does not split it.
  const rowed = answerable.filter((f) => f.variants.some((v) => v.reads?.some((r) => r !== null)));
  const joint = sharedRows(rowed);
  const reopened = (f: OpenField) => ctx.reopened.has(fieldKey(f));
  const single = (f: OpenField): CardField => {
    const options = f.variants.length > 0 ? optionsOf(f, false, reading, ctx, w) : [];
    return {
      key: fieldKey(f),
      heading: headingOf(f, w),
      options,
      remembered: rememberedOf([f], options, reading, ctx, w),
      reopened: reopened(f),
      note: f.variants.length > 0 ? null : noteOf(f, ctx.locale, w),
    };
  };
  const row = (): CardField => {
    const options = optionsOf(rowed[0]!, true, reading, ctx, w);
    return {
      key: "row",
      heading: w("row.title"),
      options,
      remembered: rememberedOf(rowed, options, reading, ctx, w),
      reopened: rowed.some(reopened),
      note: null,
    };
  };
  const fields = joint ? [row(), ...open.filter((f) => !rowed.includes(f)).map(single)] : open.map(single);
  const rowOf = new Map(reading.lines.map((l) => [l.record, l.row]));
  const records = open.flatMap((f) => (f.variants.length > 0 ? recordsOf(f) : []));
  const fallback = open.flatMap((f) => (f.example === null ? [] : [f.example]));
  const examples = [
    ...new Set(
      (records.length > 0 ? records : fallback).flatMap((r) => {
        const at = rowOf.get(r);
        return at === undefined ? [] : [at];
      }),
    ),
  ];
  return { joint, fields, questions: fields.length, rows: rowsAffected(open, reading), examples };
}

/** The answers of several filled fields as one request (ENG-08@engine AC 2). */
export function mergedAnswers(list: readonly Answers[]): Answers {
  const tables: NonNullable<Answers["tables"]> = {};
  let out: Answers = {};
  for (const answers of list) {
    out = { ...out, ...answers };
    for (const [key, t] of Object.entries(answers.tables ?? {})) {
      const before = tables[key];
      // Two fields of one row may carry the same answers: an entry goes once.
      const entries = [...(before?.direction ?? []), ...(t.direction ?? [])];
      const direction = entries.filter((e, i) => entries.findIndex((o) => sameAnswers(o, e)) === i);
      tables[key] = { ...before, ...t, ...(direction.length > 0 && { direction }) };
    }
  }
  return Object.keys(tables).length > 0 ? { ...out, tables } : out;
}
