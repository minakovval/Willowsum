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
  /** The line of the row ends here on the screen (the approved look: what it was, then how much). */
  readonly end?: boolean;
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
  /** `row` for the joint choice of whole rows, else the table and the field, and the record where two share them. */
  readonly key: string;
  readonly heading: string;
  readonly options: readonly Option[];
  /** ENG-08@engine FR 8, ENG-09@engine FR 4: what the memory says; only `as-previous` fills the field. */
  readonly remembered: {
    readonly mark: Mark;
    readonly answers: Answers;
    readonly lines: readonly Sentence[];
    /** ENG-09@engine FR 9: the tables whose offers here were not compared with the account's operations. */
    readonly unchecked: readonly number[];
  } | null;
  readonly reopened: boolean;
  /** The tables the question is about; null — the whole file. */
  readonly tables: readonly number[] | null;
  /** The row of the file that tells this field apart from another of the same name; null: none has it. */
  readonly row: number | null;
  /** A field with no variants: the sentence and where to go. */
  readonly note: { readonly to: "accounts" | "rules"; readonly text: string } | null;
}

type Mark = "as-previous" | "format-changed" | "conflict" | "differs-this-time";

/** ENG-09@engine FR 3: a remembered answer that is not asked, because it stands on the hints of its table. */
export interface HintedAnswer {
  readonly key: string;
  readonly table: number;
  readonly heading: string;
  readonly lines: readonly Sentence[];
  readonly answers: Answers;
  readonly unchecked: readonly number[];
}

export interface CardModel {
  readonly joint: boolean;
  /** The only question is what the sign of the file means: asked about one sum (`signQuestion`). */
  readonly sign: boolean;
  readonly fields: readonly CardField[];
  readonly hinted: readonly HintedAnswer[];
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
  `date-order year old-year primary-date number amount balance direction row-amount currency row-currency account-currency
  money-or-debt fee state record-class amount-role debited delimiter encoding accounts-split owner`.split(
    /\s+/,
  ),
);

/** Whether a sum is plain decimal text: a masked one («…9010») is only shown, never counted. */
export const isDecimalText = (value: string): boolean => /^-?\d+(\.\d+)?$/.test(value);

/** A sum as the screen says it: the server's text in the money of `currency`; never a number. */
export const sumText = (locale: Locale, value: string, currency: string | null): string => {
  // A sum the server masked (a number that may be a card's) is said as it came.
  if (!isDecimalText(value)) return value;
  if (!currency) return formatNumber(locale, value);
  // A code the formatter does not know (USDT) is shown beside the number.
  if (!/^[A-Z]{3}$/.test(currency)) return `${formatNumber(locale, value)} ${currency}`;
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
    const sum = { text: sumText(ctx.locale, read.magnitude, currency), strong: true };
    out.set("money", [sum]);
    out.set(
      "flow",
      read.amount === null
        ? [sum]
        : [{ text: `${w(read.amount.startsWith("-") ? "flow.out" : "flow.in")} ` }, sum],
    );
  }
  if (read.fee !== null)
    out.set("fee", [{ text: w("part.fee", { sum: sumText(ctx.locale, read.fee, currency) }) }]);
  if (read.original)
    out.set("original", [
      {
        text: w("part.original", { sum: sumText(ctx.locale, read.original.amount, read.original.currency) }),
      },
    ]);
  if (currency)
    out.set("account", [
      { text: currency === "EUR" ? w("part.accountEur") : w("part.account", { currency }) },
    ]);
  if (read.balance !== null)
    out.set("balance", [{ text: w("part.balance", { sum: sumText(ctx.locale, read.balance, currency) }) }]);
  return out;
}

const textOf = (s: Sentence): string => s.map((x) => x.text).join("");

/** The sentences without one said twice. */
const unique = (parts: readonly Sentence[]): Sentence[] => [
  ...new Map(parts.map((p) => [textOf(p), p])).values(),
];

const joined = (parts: readonly Sentence[]): Sentence =>
  parts.flatMap((p, i) => (i === 0 ? p : [{ text: ", " }, ...p]));

/** «Відповідь подіє на всі 26 рядків.»: one row has its own sentence, «всі 1» is no words. */
export function signAffects(locale: Locale, count: number): string {
  const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en-GB").select(count);
  const form = count === 1 ? "single" : rule === "one" || rule === "few" || rule === "many" ? rule : "other";
  return translate(locale, `importCard.sign.affects.${form}` as MessageKey, { count });
}

/** The column of the date in words; equal headers are told apart by their place from the left. */
function dateWords(column: number, key: string, reading: Reading, w: Words): string {
  const columns = reading.tables.find((t) => String(t.firstRecord) === key)?.columns ?? [];
  // While the main date is asked, its columns have no role yet: the variants name them.
  const asked = new Set(
    reading.open.flatMap((f) => f.variants.map((v) => v.answers.tables?.[key]?.primaryDate)),
  );
  const name = columns.find((c) => c.column === column)?.header;
  const alike = columns.filter((c) =>
    name
      ? c.header === name
      : c.column === column || asked.has(c.column) || c.role === "date" || c.role === "posting-date",
  );
  const n = alike.findIndex((c) => c.column === column) + 1;
  if (!name) return w("answer.date", { n });
  return alike.length > 1 ? w("answer.columnNth", { name, n }) : w("answer.column", { name });
}

type Roles = NonNullable<NonNullable<Answers["tables"]>[string]["roles"]>;

/** `said` with the file's word in its place, kept apart from ours (ENG-08@engine FR 15). */
function withWord(said: (word: string) => string, word: string): Sentence {
  const [before, after] = said("\u0000").split("\u0000");
  return [{ text: before! }, { text: word, bdi: true }, { text: after! }];
}

/** The column of a sum in words: its header, with its place from the left when headers are equal or empty. */
function columnSaid(what: string, column: number, key: string, reading: Reading, w: Words): Sentence {
  const columns = reading.tables.find((t) => String(t.firstRecord) === key)?.columns ?? [];
  // Headers that look the same are the same here: spaces and characters nobody sees tell nothing apart.
  const seen = (header: string | null | undefined) =>
    (header ?? "").replace(/[\p{Cf}\p{Cc}\s]+/gu, " ").trim();
  const name = seen(columns.find((c) => c.column === column)?.header);
  if (!name) return [{ text: w("answer.fromPlace", { what, n: column + 1 }) }];
  const alike = columns.filter((c) => seen(c.header) === name);
  // Its place in the table, as the words for an empty header count it.
  const n = column + 1;
  const said = alike.length > 1 ? "answer.fromNth" : "answer.from";
  return withWord((word) => w(said, { what, name: word, n }), name);
}

/** The columns of the sums in words; `whole`: nothing of `roles` is left unsaid. */
function rolesSaid(roles: Roles, key: string, reading: Reading, w: Words) {
  const said: Sentence[] = [];
  let whole = true;
  const column = (role: string, at: number) =>
    said.push(columnSaid(w(`answer.what.${role}`), at, key, reading, w));
  for (const [role, at] of Object.entries(roles)) {
    if (role === "amount" && typeof at === "number") column(role, at);
    else if (role === "amount" && at && Object.keys(at).sort().join() === "in,out") {
      column("out", (at as Record<string, number>).out!);
      column("in", (at as Record<string, number>).in!);
    } else if (role === "balance" && typeof at === "number") column(role, at);
    else if (role === "balance" && at === null) said.push([{ text: w("answer.noBalance") }]);
    else whole = false;
  }
  return { said, whole };
}

/** What the answers say in words, every one that has words, for a variant no row shows. */
function answerWords(answers: Answers, reading: Reading, ctx: CardContext, w: Words): Sentence[] {
  const out: (string | Sentence)[] = [];
  // A sign remembered for a word of the file: «word» — expense or income.
  const byWord: Sentence[] = [];
  if (answers.oldYear !== undefined)
    out.push(w("answer.oldYear", { year: [answers.oldYear].flat().at(-1)! }));
  for (const [key, a] of Object.entries(answers.tables ?? {})) {
    if (a.dateOrder === "dmy" || a.dateOrder === "mdy") out.push(w(`answer.${a.dateOrder}`));
    if (a.primaryDate !== undefined) out.push(dateWords(a.primaryDate, key, reading, w));
    if (a.roles) out.push(...rolesSaid(a.roles, key, reading, w).said);
    if (a.number === "comma" || a.number === "dot") out.push(w(`answer.${a.number}`));
    if (a.feeIncluded !== undefined) out.push(w(a.feeIncluded ? "answer.feeIn" : "answer.feeOver"));
    const sign = a.direction?.find((d) => d.field === "table")?.value;
    if (sign === "as-marked" || sign === "reversed") out.push(w(`answer.${sign}`));
    for (const d of a.direction ?? [])
      if (d.field === "row" && (d.value === "out" || d.value === "in")) out.push(w(`flow.${d.value}`));
    for (const d of a.direction ?? [])
      if (d.field === "type" && d.type !== undefined && (d.value === "out" || d.value === "in")) {
        const flow = w(`flow.${d.value}`);
        // «#3»: a word with what looks like a number is named by its row and never leaves the server (ENG-03 FR 5).
        byWord.push(
          /^#\d+$/.test(d.type)
            ? [{ text: w("answer.typeUnnamed", { flow }) }]
            : withWord((word) => w("answer.typeWord", { word, flow }), d.type),
        );
      }
    if (a.currency?.kind === "one" && a.currency.code)
      out.push(w("answer.oneCurrency", { code: a.currency.code }));
    if (a.currency?.kind === "by-row")
      out.push(w("answer.byRow", { rest: a.currency.rest ?? ctx.currency ?? "" }));
    if (a.moneyOrDebt === "money" || a.moneyOrDebt === "debt") out.push(w(`answer.${a.moneyOrDebt}`));
    const state = a.states?.at(-1);
    if (state && ["passed", "pending", "void"].includes(state.meaning))
      out.push(w(`answer.state.${state.meaning}`));
    const kind = a.recordClasses?.at(-1)?.value;
    if (kind === "operation" || kind === "total" || kind === "balance") out.push(w(`answer.class.${kind}`));
  }
  // The engine offers a block of the file two ways: left out, or written to the account chosen on «Рахунки».
  const { split, owners } = answers.accounts ?? {};
  if (split === "one" || split === "several") out.push(w(`answer.split.${split}`));
  const owner = Object.values(owners ?? {}).at(-1);
  if (owner !== undefined) out.push(w(owner === "skip" ? "answer.owner.leaveOut" : "answer.owner.account"));
  return unique([...byWord, ...out.map((x) => (typeof x === "string" ? [{ text: x }] : x))]);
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

/** The marks that fill nothing, the one that asks the most of the person first. */
const UNFILLING = ["conflict", "format-changed", "differs-this-time"] as const;

/** The answer a «differs this time» mark is about, by its field: as the server's SETTLES (engine-reading.ts). */
const SETTLES: Readonly<Record<string, keyof NonNullable<Answers["tables"]>[string]>> = {
  "date-order": "dateOrder",
  "primary-date": "primaryDate",
  direction: "direction",
  amount: "roles",
  balance: "roles",
  "balance-meaning": "moneyOrDebt",
};

/**
 * ENG-09@engine FR 9, AC 10: whether these fields' variants settle a field that «differs this time» and has no row of
 * its own on the card — the mark is then said on this row.
 */
const differsInside = (fields: readonly OpenField[], own: readonly OpenField[], reading: Reading): boolean =>
  reading.remembered?.some((r) =>
    r.fields.some(
      (x) =>
        x.mark === "differs-this-time" &&
        !own.some((o) => o.field === x.field && o.table === r.table) &&
        fields.some((f) =>
          f.variants.some((v) => v.answers.tables?.[String(r.table)]?.[SETTLES[x.field]!] !== undefined),
        ),
    ),
  ) ?? false;

/** The memory's say: one unfilling mark speaks for the joint row; it fills only with every field as-previous. */
function rememberedOf(
  fields: readonly OpenField[],
  options: readonly Option[],
  own: readonly OpenField[],
  reading: Reading,
  ctx: CardContext,
  w: Words,
): CardField["remembered"] {
  const found = fields.map((f) => {
    // Of two fields of one name (two state words) each takes only the memory that one of its variants carries.
    const twin = reading.open.filter((o) => fieldKey(o) === fieldKey(f)).length > 1;
    // ENG-09@engine: what is of the whole file (no table) the server keeps under a table of it, the first one.
    return reading.remembered
      ?.flatMap((r) =>
        f.table === null || r.table === f.table
          ? r.fields.map((x) => ({ ...x, table: r.table, checked: r.checked }))
          : [],
      )
      .find((x) => x.field === f.field && (!twin || f.variants.some((v) => holds(v.answers, x.answers))));
  });
  const known = found.filter((x) => x !== undefined);
  const inside = differsInside(fields, own, reading);
  const filling =
    !inside &&
    known.length === fields.length &&
    known.every((x) => x.mark === "as-previous" && Object.keys(x.answers).length > 0);
  const marks = [...known.map((x) => x.mark), ...(inside ? ["differs-this-time"] : [])];
  const mark: Mark | undefined =
    UNFILLING.find((m) => marks.includes(m)) ?? (filling ? "as-previous" : undefined);
  if (!mark) return null;
  const unchecked = [...new Set(known.filter((x) => x.checked === false).map((x) => x.table))];
  const answers = mergedAnswers(known.map((x) => x.answers));
  // No answers name no value: every variant would hold them.
  if (Object.keys(answers).length === 0) return { mark, answers, lines: [], unchecked };
  const [variant, another] = options.filter((o) => holds(o.answers, answers));
  if (variant && !another) return { mark, answers, lines: variant.lines, unchecked };
  const words = known.flatMap((x) => {
    const said = answerWords(x.answers, reading, ctx, w);
    return said.length > 0 ? said : [[{ text: w("answer.remembered") }]];
  });
  return { mark, answers, lines: [joined(unique(words))], unchecked };
}

/** A variant's answers without those every variant of the field carries: they were given before. */
function ownAnswers(variants: OpenField["variants"], at: number): Answers {
  const mine = variants[at]!.answers;
  if (variants.length < 2 || !mine.tables) return mine;
  const tables = Object.entries(mine.tables).map(([key, table]) => {
    const all = variants.map((v) => ({ ...v.answers.tables?.[key] }) as Record<string, unknown>);
    const given = (name: string, item: unknown) =>
      all.every((a) => Array.isArray(a[name]) && a[name].some((x) => sameAnswers(x, item)));
    const own = Object.entries(table)
      .filter(([name, x]) => !all.every((a) => sameAnswers(a[name], x)))
      // Of a list only the item this question adds is its own: the others were answered before.
      .map(([name, x]) => [name, Array.isArray(x) ? x.filter((item) => !given(name, item)) : x]);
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
    // The only variant has nothing to differ from: what it read is said as a whole row is.
    if (whole || shown.length === 1) return ["date", "desc", "flow", "fee", "original", "account"];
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
      const said = parts.flatMap((p) => (row.has(p) ? [[p, row.get(p)!] as const] : []));
      const line = joined(said.map(([, x]) => x));
      // The whole row stands in two lines: «date, description» and the money. The words stay one sentence.
      const at2 = whole ? said.findIndex(([p]) => p === "flow") : -1;
      if (at2 < 1) return [line];
      const head = joined(said.slice(0, at2).map(([, x]) => x)).length;
      return [line.map((x, n) => (n === head ? { ...x, end: true } : x))];
    }),
  }));
  return distinct(
    options,
    [
      (i) => shown[i]![0]?.get("balance") ?? null,
      (i) => {
        const said = answerWords(ownAnswers(field.variants, i), reading, ctx, w);
        return said.length > 0 ? joined(said) : null;
      },
    ],
    w,
  );
}

/**
 * ENG-08@engine FR 2: whether the only thing asked is the sign of the whole table, shown on one row — then the question
 * is that row's sum as printed, and each answer is a flow with the sum. Null: the rows are said in words.
 */
function signQuestion(
  field: OpenField,
  ctx: CardContext,
  w: Words,
): { readonly heading: string; readonly options: readonly Sentence[] } | null {
  if (field.field !== "direction" || field.variants.length !== 2) return null;
  const [record, another] = recordsOf(field);
  if (record === undefined || another !== undefined) return null;
  const signs = field.variants.map((_, i) => {
    const tables = Object.values(ownAnswers(field.variants, i).tables ?? {});
    const whole = tables.every(
      (t) => Object.keys(t).join() === "direction" && t.direction!.every((d) => d.field === "table"),
    );
    return whole ? tables[0]?.direction?.[0]?.value : undefined;
  });
  const reads = field.variants.map((v) => v.reads?.find((r) => r?.record === record));
  const marked = reads[signs.indexOf("as-marked")];
  const [one, two] = reads;
  if (!marked || !one || !two || !signs.includes("reversed") || marked.amount === null) return null;
  const { magnitude } = one;
  if (magnitude === null || !isDecimalText(magnitude) || two.magnitude !== magnitude) return null;
  // Only the direction may differ: anything else the variants say apart needs the whole row in words.
  const rest = (r: Read) => JSON.stringify([r.date, r.fee, r.original, r.currency]);
  const flows = reads.map((r) => (r!.amount?.startsWith("-") ? "out" : "in"));
  if (rest(one) !== rest(two) || flows[0] === flows[1]) return null;
  const currency = currencyOf(marked, ctx);
  const sum = sumText(ctx.locale, magnitude, currency);
  return {
    heading: w("sign.title", { sum: sumText(ctx.locale, marked.amount, currency) }),
    options: flows.map((flow) => [{ text: w(`sign.${flow}`, { sum }), strong: true }]),
  };
}

/** The one list of row readings every field with variants shares, so one tap closes all (ENG-08@engine AC 8). */
function sharedRows(fields: readonly OpenField[]): boolean {
  const [first] = fields;
  if (!first || first.variants.length < 2 || first.variants.length > MAX_ROW_VARIANTS) return false;
  if (!first.variants.every((v) => v.reads?.some((r) => r !== null && r.magnitude !== null))) return false;
  const list = (f: OpenField) => JSON.stringify(f.variants.map((v) => v.answers));
  return fields.every((f) => list(f) === list(first));
}

function headingOf(field: { readonly field: string }, w: Words): string {
  return w(`heading.${HEADINGS.has(field.field) ? field.field : "unknown"}`);
}

function noteOf(field: OpenField, locale: Locale, w: Words): NonNullable<CardField["note"]> {
  const c = field.contradiction;
  if (field.field === "account-currency" && c)
    return { to: "accounts", text: w("note.currency", { chosen: c.chosen, file: c.file.join(", ") }) };
  return { to: "rules", text: w("note.rules", { button: translate(locale, "importRules.open") }) };
}

const tablesOf = (f: OpenField): readonly number[] | null =>
  f.tables ?? (f.table === null ? null : [f.table]);

/**
 * Whether every value of a table's answers has words of its own: nothing is sent that the card does not say. An item
 * the words would not tell apart (a state, a record, the sign of one row) counts as having none.
 */
function saidWhole(table: object, key: string, reading: Reading, ctx: CardContext, w: Words): boolean {
  return Object.entries(table).every(
    ([name, value]) =>
      name !== "states" &&
      name !== "recordClasses" &&
      (name !== "roles" || rolesSaid(value as Roles, key, reading, w).whole) &&
      [value].flat().every((item: { readonly field?: unknown }) => {
        if (item.field === "row") return false;
        const one = { [name]: Array.isArray(value) ? [item] : item };
        return answerWords({ tables: { [key]: one } }, reading, ctx, w).length > 0;
      }),
  );
}

/** The `afterHints` answers the card can say whole; `unasked` are the blocking fields it has no question for. */
function hintedOf(
  unasked: readonly OpenField[],
  reading: Reading,
  ctx: CardContext,
  w: Words,
): HintedAnswer[] {
  return (reading.remembered ?? []).flatMap((r) => {
    if (unasked.some((f) => tablesOf(f)?.includes(r.table) ?? true)) return [];
    const key = String(r.table);
    let whole = true;
    const offers = r.fields.flatMap((x: Remembered["fields"][number], i): HintedAnswer[] => {
      if (!x.afterHints || x.mark !== "as-previous") return [];
      if (reading.open.some((o) => o.field === x.field && o.table === r.table)) return [];
      const table = x.answers.tables?.[key];
      // Only what is of this table alone: the hints of another one are not looked at.
      const alone =
        Object.keys(x.answers).join() === "tables" && Object.keys(x.answers.tables!).join() === key;
      const words = answerWords(x.answers, reading, ctx, w);
      if (!table || !alone || words.length === 0 || !saidWhole(table, key, reading, ctx, w)) {
        whole = false;
        return [];
      }
      return [
        {
          key: `${key}:${x.field}:${i}`,
          table: r.table,
          heading: headingOf(x, w),
          lines: [joined(words)],
          answers: x.answers,
          unchecked: r.checked === false ? [r.table] : [],
        },
      ];
    });
    // One may stand on another (the sign on its column): without all of them none is offered.
    return whole ? offers : [];
  });
}

function rowsAffected(fields: readonly OpenField[], reading: Reading): number {
  const all = reading.tables.reduce((n, t) => n + t.rows, 0);
  const of = (f: OpenField) => {
    const tables = tablesOf(f);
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
  const rowOf = new Map(reading.lines.map((l) => [l.record, l.row]));
  const sign = open.length === 1 ? signQuestion(open[0]!, ctx, w) : null;
  const worded = (options: Option[]): Option[] =>
    sign
      ? options.map((o, i) => ({ ...o, lines: [sign.options[i]!], label: textOf(sign.options[i]!) }))
      : options;
  const single = (f: OpenField): CardField => {
    const options = f.variants.length > 0 ? worded(optionsOf(f, false, reading, ctx, w)) : [];
    // Two state words, or two records, of one table are two fields of one name: their records tell them apart.
    const twin = open.filter((o) => fieldKey(o) === fieldKey(f)).length > 1;
    return {
      key: twin ? `${fieldKey(f)}:${f.example}` : fieldKey(f),
      row: twin && f.example !== null ? (rowOf.get(f.example) ?? null) : null,
      heading: sign?.heading ?? headingOf(f, w),
      options,
      remembered: rememberedOf([f], options, open, reading, ctx, w),
      reopened: reopened(f),
      tables: tablesOf(f),
      note: f.variants.length > 0 ? null : noteOf(f, ctx.locale, w),
    };
  };
  const row = (): CardField => {
    const options = worded(optionsOf(rowed[0]!, true, reading, ctx, w));
    return {
      key: "row",
      row: null,
      heading: sign?.heading ?? w("row.title"),
      options,
      remembered: rememberedOf(rowed, options, open, reading, ctx, w),
      reopened: rowed.some(reopened),
      tables: rowed.some((f) => tablesOf(f) === null) ? null : rowed.flatMap((f) => tablesOf(f)!),
      note: null,
    };
  };
  const fields = joint ? [row(), ...open.filter((f) => !rowed.includes(f)).map(single)] : open.map(single);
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
  const unasked = asked.filter((f) => !open.includes(f));
  const hinted = hintedOf(unasked, reading, ctx, w);
  return {
    joint,
    sign: sign !== null,
    fields,
    hinted,
    questions: fields.length,
    rows: rowsAffected(open, reading),
    examples,
  };
}

/** What tells one item of a list answer from another, as the server merges them; other values are replaced. */
const IDENTITY: Readonly<Record<string, (item: Record<string, unknown>) => unknown>> = {
  states: (item) => item.value,
  recordClasses: (item) => item.record,
  debited: (item) => item.record,
  direction: (item) => `${item.field}:${item.type ?? item.row ?? ""}`,
};

/** The answers of several filled fields as one request (ENG-08@engine AC 2). */
export function mergedAnswers(list: readonly Answers[]): Answers {
  const tables: Record<string, Record<string, unknown>> = {};
  let out: Answers = {};
  for (const answers of list) {
    const { accounts: before, oldYear } = out;
    out = { ...out, ...answers };
    // Each «is the year right» is a field of its own, and they share one answer: every year confirmed is sent.
    if (oldYear !== undefined && answers.oldYear !== undefined)
      out = { ...out, oldYear: [...new Set([oldYear, answers.oldYear].flat())] };
    if (before && answers.accounts) {
      const owners = { ...before.owners, ...answers.accounts.owners };
      out = { ...out, accounts: { ...before, ...answers.accounts, owners } };
    }
    for (const [key, table] of Object.entries(answers.tables ?? {})) {
      const merged = (tables[key] ??= {});
      for (const [name, value] of Object.entries(table)) {
        const identity = IDENTITY[name];
        const items = identity && [...((merged[name] as []) ?? []), ...(value as [])];
        merged[name] = items ? [...new Map(items.map((item) => [identity(item), item])).values()] : value;
      }
    }
  }
  return Object.keys(tables).length > 0 ? { ...out, tables: tables as NonNullable<Answers["tables"]> } : out;
}
