import { z } from "zod";
import { canonicalJson } from "./library.ts";
import { COLUMN_ROLES, unsafeText } from "./recipe.ts";

/**
 * Account memory (ENG-09@engine FR 1, FR 2, FR 4, FR 5, FR 11, FR 12): what was confirmed about the statements of one
 * account, per table structure. Pure rules: the content, the alignment of column names, the comparison of two tables,
 * what a saved format may fill in a new file and what a confirmation saves. Columns are numbered from 1.
 */
export const ACCOUNT_FORMAT_SCHEMA_VERSION = 1;
export const ACCOUNT_FORMAT_LIMITS = {
  columns: 500,
  name: 200,
  word: 64,
  words: 50,
  /** The content's JSON in UTF-8 bytes. */
  bytes: 256 * 1024,
  /** FR 2: from this share of common column names it is «the same format with changes». */
  similarFrom: 0.5,
} as const;

/** The closed list of fields a format remembers (FR 1). */
export const ACCOUNT_FORMAT_FIELDS = [
  "encoding",
  "delimiter",
  "headerRows",
  "dateOrder",
  "primaryDate",
  "number",
  "direction",
  "balanceMeaning",
  "currency",
  "amount",
  "balance",
  "fee",
  "states",
  "roles",
] as const;
export type AccountFormatField = (typeof ACCOUNT_FORMAT_FIELDS)[number];

/**
 * An IBAN or a run of 8 or more digits: an account or card number, never kept (FR 14). Digits may be grouped by spaces,
 * stars, dots, slashes and dashes (so a full date in a column name is masked too). The separators hold no letter or
 * digit, so a long text is read in linear time.
 */
const ACCOUNT_NUMBER =
  /[a-z]{2}\d{2}(?:[ ./\\\p{Pd}]{0,3}[a-z0-9]){11,30}|\d(?:[ *./\\\p{Pd}]{0,3}\d){7,}/giu;
/** One space for any run of spaces and invisible characters. */
const oneSpaced = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Cs}\s]+/gu, " ");
/** A word is read as `alignName` reads a name: other spaces and full-width digits hide no number. */
const holdsAccountNumber = (text: string): boolean =>
  new RegExp(ACCOUNT_NUMBER.source, "iu").test(oneSpaced(text.normalize("NFKC")));

/** A column's name as two files compare it: no diacritics, one case and Unicode form, single spaces (FR 11). */
export function alignName(header: string | null): string | null {
  if (header === null) return null;
  const folded = header
    .slice(0, 4 * ACCOUNT_FORMAT_LIMITS.name)
    .normalize("NFKD")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "");
  const aligned = oneSpaced(folded)
    .replace(ACCOUNT_NUMBER, "#")
    .trim()
    .normalize("NFC")
    .slice(0, ACCOUNT_FORMAT_LIMITS.name);
  return aligned === "" ? null : aligned;
}

const lookSchema = z.strictObject({
  type: z.enum(["date", "number", "text"]).nullable(),
  dateOrder: z.enum(["dmy", "mdy", "ymd"]).nullable(),
  decimalMark: z.enum([".", ","]).nullable(),
  signNotation: z.enum(["minus", "trailing-minus", "parentheses", "word", "unsigned"]).nullable(),
});
export type ColumnLook = z.infer<typeof lookSchema>;

/** A column of a file being read: the header as printed (null — none) and how its values look. */
export interface TableColumn {
  readonly header: string | null;
  readonly look: ColumnLook;
}
export interface FileTable {
  /** Whether the file has a header row. */
  readonly headed: boolean;
  readonly columns: readonly TableColumn[];
}

const column = z.int().min(1).max(ACCOUNT_FORMAT_LIMITS.columns);
const word = z
  .string()
  .min(1)
  .max(ACCOUNT_FORMAT_LIMITS.word)
  .refine((text) => !unsafeText(text) && !holdsAccountNumber(text));
/** Whether a state or a type word of a file may be kept: a caller drops one that may not, not the whole confirmation. */
export const isAccountFormatWord = (value: string): boolean => word.safeParse(value).success;
const currency = z.string().regex(/^[A-Z]{3}$/);

/** A remembered field: a proven or a person's value with its columns, or «not told apart» (FR 12). */
function field<V extends z.ZodType>(value: V, minColumns: number) {
  return z
    .union([
      z.strictObject({
        ground: z.enum(["proof", "person"]),
        value,
        columns: z.array(column).min(minColumns).max(ACCOUNT_FORMAT_LIMITS.columns),
      }),
      z.strictObject({ undistinguished: z.literal(true) }),
    ])
    .optional();
}

const side = z.enum(["in", "out"]);
const tableRule = z.enum(["as-marked", "reversed"]);
const fieldsSchema = z.strictObject({
  encoding: field(
    z.enum(["utf-8", "utf-16le", "utf-16be", "windows-1251", "windows-1252", "cp866", "koi8-u"]),
    0,
  ),
  delimiter: field(z.enum([",", ";", "\t", "|"]), 0),
  headerRows: field(z.int().min(0).max(100), 0),
  dateOrder: field(z.enum(["dmy", "mdy", "ymd"]), 1),
  primaryDate: field(z.null(), 1),
  number: field(z.enum([".", ","]), 1),
  direction: field(
    z.discriminatedUnion("rule", [
      z.strictObject({ rule: tableRule }),
      z.strictObject({ rule: z.literal("columns") }),
      z.strictObject({
        rule: z.literal("type"),
        types: z
          .array(z.strictObject({ value: word, side }))
          .min(1)
          .max(ACCOUNT_FORMAT_LIMITS.words),
      }),
    ]),
    1,
  ),
  balanceMeaning: field(z.enum(["money", "debt"]), 1),
  currency: field(
    z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("one"), code: currency }),
      z.strictObject({ kind: z.literal("by-row"), rest: currency.nullable() }),
    ]),
    0,
  ),
  amount: field(z.enum(["single", "debit-credit"]), 1),
  balance: field(z.enum(["printed", "none"]), 0),
  fee: field(z.enum(["included", "separate", "none"]), 0),
  states: field(
    z
      .array(z.strictObject({ value: word, meaning: z.enum(["passed", "pending", "void"]) }))
      .min(1)
      .max(ACCOUNT_FORMAT_LIMITS.words),
    1,
  ),
  /** One role for each of `columns`, in the same order. */
  roles: field(z.array(z.enum(COLUMN_ROLES)).min(1).max(ACCOUNT_FORMAT_LIMITS.columns), 1),
});
export type AccountFormatFields = z.infer<typeof fieldsSchema>;

export const accountFormatSchema = z
  .strictObject({
    schemaVersion: z.literal(ACCOUNT_FORMAT_SCHEMA_VERSION),
    headed: z.boolean(),
    columns: z
      .array(
        z.strictObject({
          name: z.string().min(1).max(ACCOUNT_FORMAT_LIMITS.name).nullable(),
          look: lookSchema,
        }),
      )
      .min(1)
      .max(ACCOUNT_FORMAT_LIMITS.columns),
    fields: fieldsSchema,
  })
  .superRefine((content, ctx) => {
    for (const [name, f] of Object.entries(content.fields)) {
      if (!f || !("columns" in f)) continue;
      const bad =
        f.columns.some((c) => c > content.columns.length) ||
        (name === "roles" && (f.value as unknown[]).length !== f.columns.length);
      if (bad) ctx.addIssue({ code: "custom", path: ["fields", name], message: "columns" });
    }
  });
export type AccountFormat = z.infer<typeof accountFormatSchema>;

/** What a person confirmed about one file: its table and the fields, each with its ground (none — not kept). */
export interface Confirmed {
  readonly table: FileTable;
  readonly fields: {
    readonly [K in AccountFormatField]?:
      | { readonly ground: "proof" | "person" | null; readonly value: unknown; readonly columns: number[] }
      | { readonly undistinguished: true };
  };
}

export class AccountFormatError extends Error {
  constructor() {
    super("The account format is not valid");
    this.name = "AccountFormatError";
  }
}

const shapeOf = (table: FileTable): Pick<AccountFormat, "headed" | "columns"> => ({
  headed: table.headed,
  columns: table.columns.map((c) => ({ name: table.headed ? alignName(c.header) : null, look: c.look })),
});

/** The words of a list that may be kept: an account number in a state or a type value drops the entry. */
const keptWords = (list: unknown): unknown[] =>
  (list as { value: string }[]).filter((entry) => !holdsAccountNumber(entry.value));

/** The content of one confirmation; a field without a ground is not kept (FR 12). */
export function contentOf(confirmed: Confirmed): AccountFormat {
  const fields: Record<string, unknown> = {};
  for (const name of ACCOUNT_FORMAT_FIELDS) {
    const f = confirmed.fields[name];
    if (!f) continue;
    if ("undistinguished" in f) fields[name] = f;
    else if (f.ground !== null) {
      let value = f.value;
      if (name === "states") value = keptWords(value);
      let empty = false;
      if (name === "direction" && (value as { rule: string }).rule === "type") {
        const types = keptWords((value as { types: unknown }).types);
        value = { rule: "type", types };
        empty = types.length === 0;
      }
      if (name === "states") empty = (value as unknown[]).length === 0;
      if (!empty) fields[name] = { ground: f.ground, value, columns: f.columns };
    }
  }
  const parsed = accountFormatSchema.safeParse({
    schemaVersion: ACCOUNT_FORMAT_SCHEMA_VERSION,
    ...shapeOf(confirmed.table),
    fields,
  });
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > ACCOUNT_FORMAT_LIMITS.bytes)
    throw new AccountFormatError();
  return parsed.data;
}

type Shape = Pick<AccountFormat, "headed" | "columns">;

/** An unknown part of a look on either side is no evidence of a change. */
const looksDiffer = (a: ColumnLook, b: ColumnLook): boolean =>
  (Object.keys(a) as (keyof ColumnLook)[]).some((k) => a[k] !== null && b[k] !== null && a[k] !== b[k]);

/** A column that changed, appeared (`saved` null) or disappeared (`column` null). */
export interface ColumnChange {
  readonly column: number | null;
  readonly saved: number | null;
  readonly name: string | null;
}

export interface Comparison {
  readonly similarity: number;
  readonly changed: readonly ColumnChange[];
}

function byName(shape: Shape): Map<string | null, number[]> {
  const map = new Map<string | null, number[]>();
  shape.columns.forEach((c, i) => {
    const at = map.get(c.name);
    if (at) at.push(i);
    else map.set(c.name, [i]);
  });
  return map;
}

/** Headerless files: the structure is the number of columns and the type of each, so the position counts (FR 2). */
function compareByPosition(saved: Shape, now: Shape): Comparison {
  const n = Math.max(saved.columns.length, now.columns.length);
  const changed: ColumnChange[] = [];
  let same = 0;
  for (let i = 0; i < n; i++) {
    const a = saved.columns[i];
    const b = now.columns[i];
    if (a && b) {
      const [x, y] = [a.look.type, b.look.type];
      if (x === null || y === null || x === y) same += 1;
      if (looksDiffer(a.look, b.look)) changed.push({ column: i + 1, saved: i + 1, name: null });
    } else changed.push({ column: b ? i + 1 : null, saved: a ? i + 1 : null, name: null });
  }
  return { similarity: same / n, changed };
}

/** Similarity is the share of common names among all the different names of the two files (FR 2). */
export function compareTables(saved: Shape, now: Shape): Comparison {
  if (saved.headed !== now.headed) return { similarity: 0, changed: [] };
  if (!saved.headed) return compareByPosition(saved, now);
  const before = byName(saved);
  const after = byName(now);
  let common = 0;
  let all = 0;
  const changed: ColumnChange[] = [];
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const a = [...(before.get(name) ?? [])];
    const b: number[] = [];
    if (name !== null) {
      all += 1;
      if (a.length > 0 && after.has(name)) common += 1;
    }
    // Columns of one name that look alike pair first; what is left is changed, new or gone.
    for (const j of after.get(name) ?? []) {
      const k = a.findIndex((i) => !looksDiffer(saved.columns[i]!.look, now.columns[j]!.look));
      if (k >= 0) a.splice(k, 1);
      else b.push(j);
    }
    for (let k = 0; k < Math.max(a.length, b.length); k++)
      changed.push({
        column: b[k] === undefined ? null : b[k]! + 1,
        saved: a[k] === undefined ? null : a[k]! + 1,
        name,
      });
  }
  return { similarity: all === 0 ? 0 : common / all, changed };
}

export type EmptyReason = "format-changed" | "ambiguous" | "undistinguished";

export type Recalled =
  | { readonly ground: "proof" | "person"; readonly value: unknown; readonly columns: readonly number[] }
  | { readonly empty: EmptyReason };

export type Recall = { readonly [K in AccountFormatField]?: Recalled };

/** The new file's number of a saved column, or why it has none (FR 2, FR 4, FR 11). */
function columnMapper(saved: AccountFormat, now: Shape): (at: number) => number | EmptyReason {
  const before = byName(saved);
  const after = byName(now);
  return (at) => {
    const was = saved.columns[at - 1]!;
    if (saved.headed !== now.headed) return "format-changed";
    let i = at - 1;
    if (saved.headed) {
      if (was.name === null || before.get(was.name)!.length > 1) return "ambiguous";
      const found = after.get(was.name) ?? [];
      if (found.length > 1) return "ambiguous";
      if (found.length === 0) return "format-changed";
      i = found[0]!;
    } else if (saved.columns.length !== now.columns.length) return "format-changed";
    return looksDiffer(was.look, now.columns[i]!.look) ? "format-changed" : i + 1;
  };
}

function recallIn(saved: AccountFormat, now: Shape): Recall {
  const map = columnMapper(saved, now);
  // «None» (no fee, no balance) is about every column: a changed, new or gone one opens it again.
  const untouched = compareTables(saved, now).changed.length === 0;
  const out: Record<string, Recalled> = {};
  for (const [name, f] of Object.entries(saved.fields)) {
    if (!f) continue;
    if ("undistinguished" in f) {
      out[name] = { empty: "undistinguished" };
      continue;
    }
    const mapped = f.columns.map(map);
    const failed = mapped.find((m): m is EmptyReason => typeof m === "string");
    if (name === "roles") {
      // Each role stands on its own column.
      const kept = mapped.flatMap((m, i) => (typeof m === "number" ? [i] : []));
      out[name] =
        kept.length > 0
          ? {
              ground: f.ground,
              value: kept.map((i) => (f.value as string[])[i]),
              columns: kept.map((i) => mapped[i] as number),
            }
          : { empty: failed! };
    } else if (failed) out[name] = { empty: failed };
    else if (f.value === "none" && f.columns.length === 0 && !untouched)
      out[name] = { empty: "format-changed" };
    else out[name] = { ground: f.ground, value: f.value, columns: mapped as number[] };
  }
  return out as Recall;
}

/**
 * Every saved field for a new file: the value with the new file's column numbers, or why it is empty. A value that the
 * memory does not hold (a new state word) is simply not among those returned.
 */
export const recall = (saved: AccountFormat, table: FileTable): Recall => recallIn(saved, shapeOf(table));

/** A saved value with where its columns are now, whatever their look; null — that column is not found. */
export type Held = {
  readonly [K in AccountFormatField]?: {
    readonly value: unknown;
    readonly columns: readonly (number | null)[];
  };
};

/**
 * FR 4: what was saved, also for a column whose look changed — `recall` gives no value there, and a file that proves
 * another one has to be told apart from a file that proves the same.
 */
export function heldValues(saved: AccountFormat, table: FileTable): Held {
  const now = shapeOf(table);
  const before = byName(saved);
  const after = byName(now);
  const placeOf = (at: number): number | null => {
    if (saved.headed !== now.headed) return null;
    if (!saved.headed) return saved.columns.length === now.columns.length ? at : null;
    const { name } = saved.columns[at - 1]!;
    const found = after.get(name) ?? [];
    return name !== null && before.get(name)!.length === 1 && found.length === 1 ? found[0]! + 1 : null;
  };
  return Object.fromEntries(
    Object.entries(saved.fields).flatMap(([name, f]) =>
      f && "value" in f ? [[name, { value: f.value, columns: f.columns.map(placeOf) }]] : [],
    ),
  );
}

/** The content with its columns in one order, so that a moved column alone is the same content. */
function canonical(content: AccountFormat): string {
  const keys = content.columns.map((c) => canonicalJson(c));
  const order = keys.map((_, i) => i);
  if (content.headed) order.sort((a, b) => (keys[a]! < keys[b]! ? -1 : keys[a]! > keys[b]! ? 1 : a - b));
  // A field names its columns by what they are, so an added column does not look like a change of every field.
  const at = new Map(
    content.columns.map((_, i) => [
      i + 1,
      content.headed ? `${keys[i]!}#${keys.slice(0, i).filter((k) => k === keys[i]).length}` : String(i + 1),
    ]),
  );
  const sorted = (list: readonly unknown[]) => list.map((e) => canonicalJson(e)).sort();
  const fields: Record<string, unknown> = {};
  for (const [name, f] of Object.entries(content.fields)) {
    if (!f) continue;
    if (!("columns" in f)) fields[name] = f;
    else if (name === "roles")
      fields[name] = {
        ground: f.ground,
        roles: sorted(f.columns.map((c, i) => [at.get(c)!, (f.value as string[])[i]])),
      };
    else {
      let value: unknown = f.value;
      if (name === "states") value = sorted(value as unknown[]);
      if (name === "direction" && (value as { rule: string }).rule === "type")
        value = { rule: "type", types: sorted((value as { types: unknown[] }).types) };
      // Debit and credit keep their order.
      fields[name] = { ground: f.ground, value, columns: f.columns.map((c) => at.get(c)!) };
    }
  }
  return canonicalJson({ headed: content.headed, columns: order.map((i) => content.columns[i]), fields });
}

/** A part of a look the file does not show is no news: it stays as the same column had it. */
function withKnownLooks(saved: AccountFormat, next: AccountFormat): AccountFormat {
  const map = columnMapper(saved, next);
  const columns = [...next.columns];
  saved.columns.forEach((was, i) => {
    const at = map(i + 1);
    if (typeof at !== "number") return;
    const look = { ...columns[at - 1]!.look };
    for (const k of Object.keys(look) as (keyof ColumnLook)[])
      if (look[k] === null) look[k] = was.look[k] as never;
    columns[at - 1] = { ...columns[at - 1]!, look };
  });
  return { ...next, columns };
}

/** Words of one column accumulate: a file without «Declined» does not forget it; the new answer wins. */
function joined<T extends { value: string }>(before: readonly T[], now: readonly T[]): T[] {
  const words = new Map(before.map((e) => [e.value, e]));
  // Set anew, a confirmed word moves to the end: over the ceiling the ones confirmed longest ago go.
  for (const e of now) {
    words.delete(e.value);
    words.set(e.value, e);
  }
  return [...words.values()].slice(-ACCOUNT_FORMAT_LIMITS.words);
}

const sameColumns = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((c) => b.includes(c));

type Words = readonly { readonly value: string; readonly meaning?: string; readonly side?: string }[];

/** Whether a new value keeps what an earlier one said: words that accumulate replace only by another meaning. */
function keepsValue(was: unknown, now: unknown): boolean {
  const words = (v: unknown): Words | null =>
    Array.isArray(v) && typeof v[0] === "object" ? v : ((v as { types?: Words } | null)?.types ?? null);
  const [before, after] = [words(was), words(now)];
  if (!before || !after) return canonicalJson(was) === canonicalJson(now);
  const said = new Map(after.map((w) => [w.value, w.meaning ?? w.side]));
  return before.every((w) => !said.has(w.value) || said.get(w.value) === (w.meaning ?? w.side));
}

/**
 * ENG-09@engine FR 7: the fields whose remembered value a confirmation replaced — `next` is what it saved over `saved`.
 * A field the file did not confirm, had no value before or whose column changed is no correction.
 */
export function replacedFields(
  saved: AccountFormat,
  confirmed: Confirmed,
  next: AccountFormat,
): AccountFormatField[] {
  // The look of a column follows the person's answer (a date order, a decimal mark): it does not hide the correction.
  const told = (name: "dateOrder" | "number") => {
    const field = confirmed.fields[name];
    return !!field && !("undistinguished" in field) && field.ground === "person";
  };
  const recalled: Recall = recallIn(saved, {
    ...next,
    columns: next.columns.map(({ name, look }) => ({
      name,
      look: {
        ...look,
        ...(told("dateOrder") && { dateOrder: null }),
        ...(told("number") && { decimalMark: null }),
      },
    })),
  });
  return ACCOUNT_FORMAT_FIELDS.filter((name) => {
    const was = recalled[name];
    const given = confirmed.fields[name];
    // Columns the file cannot tell apart (FR 12) correct nothing.
    if (!given || "undistinguished" in given || !was || "empty" in was) return false;
    const now = next.fields[name];
    if (!now || "undistinguished" in now) return true;
    // Debit and credit keep their order: swapped, every sum of the table changes its side.
    const unmoved =
      name === "amount"
        ? canonicalJson(was.columns) === canonicalJson(now.columns)
        : sameColumns(was.columns, now.columns);
    return !unmoved || !keepsValue(was.value, now.value);
  });
}

export type NextFormat =
  | { readonly kind: "same" }
  | {
      readonly kind: "new" | "version";
      readonly content: AccountFormat;
      readonly fields: AccountFormatField[];
    };

/**
 * What a confirmation saves (FR 5). A saved field the file did not confirm stays only while the new file would be
 * filled from it (unchanged columns, or an unchanged table for a field without one), with its old ground.
 */
export function nextFormat(saved: AccountFormat | null, confirmed: Confirmed): NextFormat {
  const read = contentOf(confirmed);
  const comparison = saved ? compareTables(saved, read) : null;
  if (!saved || comparison!.similarity < ACCOUNT_FORMAT_LIMITS.similarFrom)
    return { kind: "new", content: read, fields: Object.keys(read.fields) as AccountFormatField[] };
  const next = withKnownLooks(saved, read);
  const recalled = recallIn(saved, next);
  const fields: Record<string, unknown> = { ...next.fields };
  for (const [name, kept] of Object.entries(recalled) as [AccountFormatField, Recalled][]) {
    const now = next.fields[name];
    if (!now) {
      const untouched = comparison!.changed.length === 0;
      if ("empty" in kept) {
        if (kept.empty === "undistinguished" && untouched) fields[name] = saved.fields[name];
      } else if (kept.columns.length > 0 || untouched) fields[name] = { ...kept, columns: [...kept.columns] };
    } else if ("undistinguished" in now) {
      // FR 12: columns this file cannot tell apart take nothing back from a value saved for them.
      if (!("empty" in kept)) fields[name] = { ...kept, columns: [...kept.columns] };
    } else if (!("empty" in kept) && sameColumns(now.columns, kept.columns)) {
      if (name === "states")
        fields[name] = { ...now, value: joined(kept.value as never[], now.value as never[]) };
      type Typed = { rule: string; types: { value: string }[] };
      const [was, is] = [kept.value as Typed, now.value as Typed];
      if (name === "direction" && was.rule === "type" && is.rule === "type")
        fields[name] = { ...now, value: { rule: "type", types: joined(was.types, is.types) } };
    }
  }
  // A direction by type whose every word held a number is not kept, and no other rule is carried over in its place.
  const answered = confirmed.fields.direction;
  const direction = recalled.direction;
  if (
    answered &&
    "ground" in answered &&
    answered.ground !== null &&
    !next.fields.direction &&
    direction &&
    !("empty" in direction)
  )
    if ((direction.value as { rule: string }).rule !== "type") delete fields.direction;
  const content = accountFormatSchema.parse({ ...next, fields });
  if (canonical(content) === canonical(saved)) return { kind: "same" };
  const before = JSON.parse(canonical(saved)) as { fields: Record<string, unknown> };
  const after = JSON.parse(canonical(content)) as { fields: Record<string, unknown> };
  const changedFields = ACCOUNT_FORMAT_FIELDS.filter(
    (f) => canonicalJson(before.fields[f] ?? null) !== canonicalJson(after.fields[f] ?? null),
  );
  return { kind: "version", content, fields: changedFields };
}

type StoredField = NonNullable<AccountFormatFields[AccountFormatField]>;

/** What a person sets a remembered field to (FR 13). */
export type FieldChange =
  { readonly value: unknown; readonly columns: readonly number[] } | { readonly undistinguished: true };

const repeats = (list: readonly unknown[]) => new Set(list).size !== list.length;

/**
 * The format with one field as a person set it (FR 13), the ground «person», every other field as it was; null — it
 * says the same as before. A value the schema does not take, a column the format has not, a column or a word named
 * twice — `AccountFormatError`.
 */
export function changeField(
  saved: AccountFormat,
  name: AccountFormatField,
  change: FieldChange,
): AccountFormat | null {
  const was = saved.fields[name];
  const withGround = (ground: "proof" | "person") =>
    accountFormatSchema.safeParse({
      ...saved,
      fields: {
        ...saved.fields,
        [name]:
          "undistinguished" in change
            ? { undistinguished: true }
            : { ground, value: change.value, columns: change.columns },
      },
    });
  const parsed = withGround("person");
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > ACCOUNT_FORMAT_LIMITS.bytes)
    throw new AccountFormatError();
  if (!("undistinguished" in change)) {
    const value = parsed.data.fields[name] as { value: unknown };
    const words =
      name === "states"
        ? (value.value as { value: string }[])
        : ((value.value as { types?: { value: string }[] } | null)?.types ?? []);
    if (repeats(change.columns) || repeats(words.map((w) => w.value))) throw new AccountFormatError();
  }
  // With the ground it had, the same answer is the same content.
  const ground = was && "ground" in was ? was.ground : "person";
  if (was && canonical(withGround(ground).data!) === canonical(saved)) return null;
  return parsed.data;
}

const counted = (keys: readonly string[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const key of keys) out[key] = (out[key] ?? 0) + 1;
  return out;
};

/** The audit log's longest value. */
const DESCRIPTION_MAX = 1000;

/**
 * A field as the audit log holds it (FR 14), without anything of a file: columns by number, the words of states and
 * types only counted by their meaning, everything else from a closed list; null — not remembered.
 */
export function describeField(field: StoredField | undefined): string | null {
  if (!field) return null;
  if ("undistinguished" in field) return JSON.stringify({ undistinguished: true });
  let value: unknown = field.value;
  const typed = value as { rule?: string; types?: { side: string }[] } | null;
  if (Array.isArray(value) && typeof value[0] === "object")
    value = counted((value as { meaning: string }[]).map((s) => s.meaning));
  else if (typed?.types) value = { rule: typed.rule, ...counted(typed.types.map((t) => t.side).sort()) };
  const text = JSON.stringify({ ground: field.ground, value, columns: field.columns });
  if (text.length <= DESCRIPTION_MAX) return text;
  // Only the columns, and the roles beside them, grow: both are then told by their number.
  return JSON.stringify({
    ground: field.ground,
    value: Array.isArray(value) ? counted(value as string[]) : value,
    columns: field.columns.length,
  });
}
