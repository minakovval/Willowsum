// ENG-09@engine FR 3, FR 4, FR 5, FR 12: what a person confirmed of a file read by the new engine, as account memory keeps
// it, and what memory offers for the open fields of a later file. Pure over the engine's reading and the memory's port.
// Memory never changes the reading a person sees: it only offers answers, which the person sends like any others.
import {
  alignName,
  isAccountFormatWord,
  type Confirmed,
  type FileTable,
  type FoundFormat,
  type Held,
  type Recall,
} from "../../import-recipes/index.ts";
import type {
  EngineAnswers,
  EngineOpenField,
  EngineReading,
  EngineTable,
  EngineTableAnswers,
} from "../../file-parsers/index.ts";
import { derivedId } from "./account-ids.ts";
import { checkAgainstAccount, type CheckedField, type CheckInput } from "./account-history.ts";
import { without } from "./engine-answers.ts";

/** The words of one list that are kept, and the different tables one file is searched for. */
const WORDS = 50;
export const SEARCHES = 20;
/** A state word the engine masked: only its record is told, so it names no word of another file. */
const BY_RECORD = /^#\d+$/;

/** One field as memory fills or marks it; `answers` hold this field alone and are empty for «format-changed» (FR 4),
 * «conflict» (FR 3) and «differs-this-time» (FR 9). */
export interface RememberedField {
  readonly field: string;
  readonly answers: EngineAnswers;
  readonly mark: "as-previous" | "format-changed" | "differs-this-time" | "conflict";
  /** FR 3, FR 4: not an open field — the file proves another value than memory holds; the look at the rows is asked. */
  readonly contradicts?: true;
  /** A sign rule's or the states' columns, from 1: the answer is for these alone (FR 1). */
  readonly columns?: readonly number[];
  /** Open only once other hints are given: the reading a person sees does not show it yet. */
  readonly underHints?: true;
}

/** What memory offers for one table of a parse; its version stays with the batch (FR 5). */
export interface RememberedTable {
  readonly table: number;
  readonly format: { readonly id: string; readonly version: number };
  /** The format's number within the account. */
  readonly number: number;
  readonly similarity: number;
  /** The file's columns that changed or appeared, from 0. */
  readonly changedColumns: readonly number[];
  readonly fields: readonly RememberedField[];
  /** FR 9: false — not checked against the account's operations; absent — nothing was compared. */
  readonly checked?: boolean;
}

export function fileTableOf(table: EngineTable): FileTable {
  const columns = [...table.columns].sort((a, b) => a.column - b.column);
  return {
    headed: columns.some((c) => c.header !== null && alignName(c.header) !== null),
    // A reading stored before looks were told has none: unknown is no evidence of a change.
    columns: columns.map(({ header, look }) => ({
      header,
      look: look ?? { type: null, dateOrder: null, decimalMark: null, signNotation: null },
    })),
  };
}

/**
 * A file as memory is searched with it: a date order or decimal mark the person chose is the value of a field, not the
 * look of the file, so their correction does not say that the bank changed the column (FR 2).
 */
export function searchedTable(table: EngineTable): FileTable {
  const { headed, columns } = fileTableOf(table);
  const chosen = (fact: { readonly basis: string; readonly columns: readonly number[] } | undefined) =>
    new Set(fact?.basis === "person" ? fact.columns : []);
  const [dates, numbers] = [chosen(table.facts?.dateOrder), chosen(table.facts?.number)];
  const at = table.columns.map((c) => c.column).sort((a, b) => a - b);
  return {
    headed,
    columns: columns.map(({ header, look }, i) => ({
      header,
      look: {
        ...look,
        ...(dates.has(at[i]!) && { dateOrder: null }),
        ...(numbers.has(at[i]!) && { decimalMark: null }),
      },
    })),
  };
}

type Fields = {
  -readonly [K in keyof Confirmed["fields"]]: Confirmed["fields"][K];
};

type Read = Pick<EngineReading, "tables" | "status" | "entered" | "rejected">;

/** The facts that stand on the balance chain: a balance the person typed is no proof of them (ENG-07@engine FR 12). */
const CHAINED: ReadonlySet<string> = new Set(["amount", "balance", "direction", "fee"]);

/** What the file proves of a field (ENG-09@engine FR 12), columns from 1; null — nothing with a ground. */
function factOf(
  table: EngineTable,
  name: keyof NonNullable<EngineTable["facts"]>,
  read: Pick<Read, "entered">,
) {
  const fact = table.facts?.[name];
  if (!fact || !("basis" in fact)) return null;
  if (read.entered && fact.basis === "proof" && CHAINED.has(name)) return null;
  return { ground: fact.basis, value: fact.value as unknown, columns: fact.columns.map((c) => c + 1) };
}

/** What the person's used answers and the file's proof tell of one table; null — nothing has a ground. */
function confirmedOf(table: EngineTable, used: EngineAnswers, read: Read): Confirmed | null {
  const own: EngineTableAnswers = used.tables?.[String(table.firstRecord)] ?? {};
  const columnsOf = (role: string) => table.columns.filter((c) => c.role === role).map((c) => c.column + 1);
  const fields: Fields = {};
  const put = (
    name: keyof Fields,
    value: unknown,
    columns: number[],
    ground: "person" | "proof" = "person",
  ) => {
    fields[name] = { ground, value, columns };
  };
  if (used.encoding !== undefined) put("encoding", used.encoding, []);
  if (used.delimiter !== undefined) put("delimiter", used.delimiter, []);

  const proven =
    !own.roles &&
    !read.entered &&
    read.status.groups.length > 0 &&
    read.status.groups.every(({ status }) => status.startsWith("verified"));
  const roles = own.roles ?? (proven ? table.roles : undefined);
  const ground = own.roles ? "person" : "proof";
  const amount = roles?.amount ?? null;
  const amounts =
    amount === null ? [] : typeof amount === "number" ? [amount + 1] : [amount.out + 1, amount.in + 1];
  if (roles && amount !== null) {
    put("amount", typeof amount === "number" ? "single" : "debit-credit", amounts, ground);
    const balance = roles.balance;
    put("balance", balance === null ? "none" : "printed", balance === null ? [] : [balance + 1], ground);
  }

  const date = own.primaryDate ?? table.roles.date;
  if (own.dateOrder !== undefined && date !== null) put("dateOrder", own.dateOrder, [date + 1]);
  if (own.primaryDate !== undefined) put("primaryDate", null, [own.primaryDate + 1]);
  if (own.number !== undefined && amounts.length > 0) put("number", own.number, amounts);

  // An answer about one row is never remembered; with both a table's and a type's answer none is told to be the one used.
  const whole = own.direction?.flatMap((a) => (a.field === "table" ? [a.value] : [])) ?? [];
  const types = own.direction?.flatMap((a) => (a.field === "type" ? [a] : [])) ?? [];
  if (whole.length > 0 && types.length === 0 && amounts.length > 0 && !table.plusOnly)
    put("direction", { rule: whole[0] }, amounts);
  const marks = columnsOf("direction");
  if (whole.length === 0 && marks.length === 1) {
    const kept = types
      .filter((a) => !BY_RECORD.test(a.type) && isAccountFormatWord(a.type))
      .slice(0, WORDS)
      .map((a) => ({ value: a.type, side: a.value }));
    // Every word dropped is still told: memory then keeps no older rule in place of the person's last answer.
    if (types.length > 0) put("direction", { rule: "type", types: kept }, marks);
  }

  const balanceColumn = own.roles?.balance ?? table.roles.balance;
  if (own.moneyOrDebt !== undefined && typeof balanceColumn === "number")
    put("balanceMeaning", own.moneyOrDebt, [balanceColumn + 1]);
  if (own.currency?.kind === "one") put("currency", own.currency, []);
  const currencies = columnsOf("currency");
  if (own.currency?.kind === "by-row" && currencies.length === 1) put("currency", own.currency, currencies);
  const fees = columnsOf("fee");
  if (own.feeIncluded !== undefined && fees.length === 1)
    put("fee", own.feeIncluded ? "included" : "separate", fees);
  const states = (own.states ?? [])
    .filter((s) => !BY_RECORD.test(s.value) && isAccountFormatWord(s.value))
    .slice(0, WORDS);
  const stateColumns = columnsOf("state");
  if (states.length > 0 && stateColumns.length > 0) put("states", states, stateColumns);

  // For a field the person did not answer the file's own proof is kept (FR 12).
  const fact = (name: "dateOrder" | "number" | "direction" | "fee", answered: boolean) => {
    const found = answered || fields[name] ? null : factOf(table, name, read);
    if (!found) return;
    // The columns a person's answer would name, where the fact is about them: the same memory is then told twice.
    const usual =
      name === "dateOrder" && table.roles.date !== null
        ? [table.roles.date + 1]
        : name === "number" && table.roles.amount !== null
          ? typeof table.roles.amount === "number"
            ? [table.roles.amount + 1]
            : [table.roles.amount.out + 1, table.roles.amount.in + 1]
          : null;
    const columns = usual?.every((c) => found.columns.includes(c)) ? usual : found.columns;
    put(name, found.value, columns, found.ground);
  };
  fact("dateOrder", own.dateOrder !== undefined);
  fact("number", own.number !== undefined);
  // An answer about one row alone says nothing of the rule.
  fact("direction", whole.length > 0 || types.length > 0);
  fact("fee", own.feeIncluded !== undefined);
  const primary = table.facts?.primaryDate;
  if (primary && "undistinguished" in primary && own.primaryDate === undefined)
    fields.primaryDate = { undistinguished: true };

  return Object.keys(fields).length > 0 ? { table: fileTableOf(table), fields } : null;
}

/**
 * What one applied file tells the memory of one account (FR 1, FR 12): `rows` — the rows of the file that went into it.
 * `answers` are the kept ones; only what the reading used counts. Tables of one look and one content are told once.
 */
export function rememberable(
  read: Read,
  answers: EngineAnswers,
  rows: ReadonlySet<number>,
  batchFileId: string,
): { readonly source: string; readonly confirmed: Confirmed }[] {
  const used = without(answers, read.rejected).answers;
  const out: { source: string; confirmed: Confirmed }[] = [];
  const told = new Set<string>();
  for (const table of read.tables) {
    if (out.length >= SEARCHES) break;
    if (!table.operations.some(({ row }) => rows.has(row))) continue;
    const confirmed = confirmedOf(table, used, read);
    const content = JSON.stringify(confirmed);
    if (!confirmed || told.has(content)) continue;
    told.add(content);
    const source =
      out.length === 0 ? batchFileId : derivedId(`account-memory:${batchFileId}:${table.firstRecord}`);
    out.push({ source, confirmed });
  }
  return out;
}

/** The fields a file may prove against memory, as the card names them. */
const PROVABLE = {
  dateOrder: "date-order",
  primaryDate: "primary-date",
  number: "number",
  direction: "direction",
  amount: "amount",
  balance: "balance",
  fee: "fee",
} as const;
type Provable = keyof typeof PROVABLE;

/**
 * Whether the proven value is another one than memory holds for the same thing; in doubt it is not (FR 1, FR 4).
 * `columns` — the proof's, from 1.
 */
function differs(
  name: Provable,
  held: NonNullable<Held[Provable]>,
  value: unknown,
  columns: number[],
): boolean {
  const present = held.columns.filter((c) => c !== null);
  const gone = present.length < held.columns.length;
  const moved = !gone && !same(present, columns);
  // The saved column is still in the file and the proof is about others.
  const elsewhere = !gone && present.length > 0 && !present.some((c) => columns.includes(c));
  if (name === "primaryDate") return moved;
  // Debit and credit keep their order: swapped, every sum changes its side.
  if (name === "amount") return held.value !== value || moved;
  if (name === "balance") return held.value !== value || (value === "printed" && moved);
  if (name === "direction") {
    const was = (held.value as { rule: string }).rule;
    const is = (value as { rule: string }).rule;
    // Words of a type column may say the same as the sign, and a sign rule is not carried to another column.
    const comparable = was !== "type" && (was === "columns") === (is === "columns");
    return comparable && was !== is && !gone && present.every((c) => columns.includes(c));
  }
  return held.value !== value && !elsewhere;
}

/** FR 3, FR 4, EC 4: the fields the file proves against what memory holds; the proof stays in force. */
function contradictions(
  table: EngineTable,
  found: FoundFormat,
  reading: EngineReading,
  /** The open fields of the reading, by `openAt`. */
  asked: ReadonlySet<string>,
): RememberedField[] {
  const changed = new Set(found.changed.flatMap((c) => (c.column === null ? [] : [c.column])));
  return (Object.keys(PROVABLE) as Provable[]).flatMap((name) => {
    const field = PROVABLE[name];
    const fact = factOf(table, name, reading);
    const held = found.held?.[name];
    if (!fact || fact.ground !== "proof" || !held) return [];
    if (asked.has(openAt(table.firstRecord, field))) return [];
    if (!differs(name, held, fact.value, fact.columns)) return [];
    const touched =
      held.columns.some((c) => c === null || changed.has(c)) ||
      fact.columns.some((c) => changed.has(c)) ||
      // A value of no column («none») is about the whole table.
      (held.columns.length === 0 && found.changed.length > 0);
    const mark = touched ? ("format-changed" as const) : ("conflict" as const);
    return [{ field, answers: {}, mark, contradicts: true as const }];
  });
}

/**
 * One field of one table. A file may hold many tables, so the lists over them are looked up, never searched once per
 * table (IMP-19@PoC).
 */
const openAt = (table: number | null, field: string) => `${table}|${field}`;
const openIn = ({ open }: EngineReading) => new Set(open.map((o) => openAt(o.table, o.field)));

/** As `find` by this key: the first one wins. */
function firstBy<T, K>(list: readonly T[], key: (item: T) => K): Map<K, T> {
  const out = new Map<K, T>();
  for (const item of list) if (!out.has(key(item))) out.set(key(item), item);
  return out;
}

/** As `filter` by this key, the order kept. */
function allBy<T, K>(list: Iterable<T>, key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of list) {
    const group = out.get(key(item));
    if (group) group.push(item);
    else out.set(key(item), [item]);
  }
  return out;
}

/** The batch's own marks that the file contradicts memory. */
export const contradicting = (remembered: readonly RememberedTable[]): RememberedTable[] =>
  remembered.flatMap((entry) => {
    const fields = entry.fields.filter((f) => f.contradicts);
    return fields.length > 0 ? [{ ...entry, fields }] : [];
  });

/** The open field of the engine that each remembered field answers, and the answer it takes. */
const OPEN = {
  number: ["number", "number"],
  "date-order": ["dateOrder", "dateOrder"],
  "primary-date": ["primaryDate", "primaryDate"],
  amount: ["amount", "roles"],
  balance: ["balance", "roles"],
  direction: ["direction", "direction"],
  fee: ["fee", "feeIncluded"],
  state: ["states", "states"],
  "balance-meaning": ["balanceMeaning", "moneyOrDebt"],
  currency: ["currency", "currency"],
  encoding: ["encoding", "encoding"],
  delimiter: ["delimiter", "delimiter"],
} as const;
type OpenName = keyof typeof OPEN;

/** A hint being tried: the table it is for and the answer it gives. */
interface Hint {
  readonly id: string;
  readonly table: number;
  readonly field: OpenName;
  /** Null for an answer of the whole file. */
  readonly of: number | null;
  /** What is offered when the engine takes it. */
  readonly offer: RememberedField;
  /** The batch's earlier reading offered it: the engine has taken it once. */
  readonly held: boolean;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const answerKey = (field: OpenName) => OPEN[field][1];

/** The states of a variant answer this field's word last. */
const wordOf = (variant: EngineAnswers, table: number) => variant.tables?.[String(table)]?.states?.at(-1);

const tableHint = (table: number, key: keyof EngineTableAnswers, value: unknown): EngineAnswers => ({
  tables: { [String(table)]: { [key]: value } as EngineTableAnswers },
});

/**
 * The answer of an open field that memory gives, taken from what the field offers itself; null — none. `held` — what
 * memory holds, wherever it is in this file.
 */
export function hintOf(
  open: EngineOpenField,
  table: number,
  recalled: Recall,
  held?: Held,
): EngineAnswers | null {
  // The year, the row questions and the questions about accounts are in no memory and no template.
  if (!Object.hasOwn(OPEN, open.field)) return null;
  const field = open.field as OpenName;
  const [name] = OPEN[field];
  const found = recalled[name];
  if (!found || "empty" in found) return null;
  const { value, columns } = found;
  const variants = open.variants.map((v) => v.answers);
  const own = (v: EngineAnswers) => v.tables?.[String(table)];
  if (field === "encoding" || field === "delimiter")
    return variants.some((v) => v[field] === value) ? { [field]: value as string } : null;
  if (field === "amount" || field === "balance") {
    // The roles are one answer: every remembered half must match, and what is not remembered must not differ.
    const half = (name: "amount" | "balance") => {
      const r = recalled[name];
      return r && !("empty" in r) ? r : null;
    };
    // FR 4: one answer fills both columns, so a changed half leaves the other unfilled too. «No balance column» is
    // empty in any changed table and is of no column: it does not hold back the unchanged sum while the engine offers
    // no balance.
    const none = held?.balance?.value === "none";
    if ([recalled.amount, none ? undefined : recalled.balance].some((r) => r && "empty" in r)) return null;
    const [amount, balance] = [half("amount"), half("balance")];
    const unsure = none && recalled.balance && "empty" in recalled.balance;
    if (unsure && variants.some((v) => own(v)?.roles && own(v)!.roles!.balance !== null)) return null;
    const matching = variants.flatMap((v) => {
      const roles = own(v)?.roles;
      if (!roles) return [];
      const read = typeof roles.amount === "number" ? [roles.amount] : [roles.amount.out, roles.amount.in];
      if (
        amount &&
        !same(
          read.map((c) => c + 1),
          amount.columns,
        )
      )
        return [];
      if (balance && !same(roles.balance === null ? [] : [roles.balance + 1], balance.columns)) return [];
      return [roles];
    });
    return new Set(matching.map((r) => JSON.stringify(r))).size === 1
      ? tableHint(table, "roles", matching[0])
      : null;
  }
  if (field === "state") {
    const words = value as { value: string; meaning: string }[];
    const state = variants
      .map((v) => wordOf(v, table))
      .find((s) => s && words.some((w) => w.value === s.value && w.meaning === s.meaning));
    return state ? tableHint(table, "states", [state]) : null;
  }
  if (field === "direction") {
    const rule = value as { rule: string; types?: { value: string; side: "in" | "out" }[] };
    if (rule.rule === "type") {
      // The engine names no types of a file: a word it does not have makes it reject the answer, and there is no hint.
      if (variants.length > 0 || !rule.types) return null;
      return tableHint(
        table,
        "direction",
        rule.types.map((t) => ({ field: "type", type: t.value, value: t.side })),
      );
    }
    const answer = variants
      .flatMap((v) => own(v)?.direction ?? [])
      .find((a) => a.field === "table" && a.value === rule.rule);
    return answer ? tableHint(table, "direction", [answer]) : null;
  }
  const wanted = field === "primary-date" ? columns[0]! - 1 : field === "fee" ? value === "included" : value;
  if (field === "fee" && value === "none") return null;
  const key = answerKey(field) as
    "number" | "dateOrder" | "primaryDate" | "feeIncluded" | "moneyOrDebt" | "currency";
  return variants.some((v) => same(own(v)?.[key], wanted)) ? tableHint(table, key, wanted) : null;
}

/** FR 1, EC 9: a sign rule and state words are not carried to another column than the one they were given for. */
function onItsColumn(
  offer: Pick<RememberedField, "field" | "columns" | "answers">,
  table: EngineTable | undefined,
  person: EngineAnswers,
): boolean {
  const { field, columns, answers } = offer;
  if (!columns || !table || (field !== "direction" && field !== "state")) return true;
  const key = String(table.firstRecord);
  const byType = answers.tables?.[key]?.direction?.[0]?.field === "type";
  let now: number[];
  if (field === "state" || byType) {
    const role = field === "state" ? "state" : "direction";
    now = table.columns.filter((c) => c.role === role).map((c) => c.column);
  } else {
    const amount = person.tables?.[key]?.roles?.amount ?? table.roles.amount;
    // Not told yet: the sum's own hint is what this one stands on.
    if (amount === null) return true;
    now = typeof amount === "number" ? [amount] : [amount.out, amount.in];
  }
  return same(
    now.map((c) => c + 1),
    columns,
  );
}

/** The open fields of one table that have no answer of the person's; the file's own go with `withFile`. */
function openOf(
  /** The reading's open fields, or those of this table alone where the file's own are not asked for. */
  fields: readonly EngineOpenField[],
  table: number,
  withFile: boolean,
  person: EngineAnswers,
): { readonly open: EngineOpenField; readonly id: string }[] {
  return fields.flatMap((open) => {
    if (!Object.hasOwn(OPEN, open.field)) return [];
    const field = open.field as OpenName;
    const file = field === "encoding" || field === "delimiter";
    if (file ? !withFile : open.table !== table) return [];
    if (file) return person[field] === undefined ? [{ open, id: `|${field}` }] : [];
    const own = person.tables?.[String(table)];
    if (field === "state") {
      const word = open.variants.map((v) => wordOf(v.answers, table)?.value).find(Boolean);
      if (word === undefined || BY_RECORD.test(word) || own?.states?.some((s) => s.value === word)) return [];
      return [{ open, id: `${table}|state|${word}` }];
    }
    // The roles answer both the amount and the balance.
    return own?.[answerKey(field) as keyof EngineTableAnswers] === undefined
      ? [{ open, id: `${table}|${field}` }]
      : [];
  });
}

/** The person's answers with the hints laid over them; a list takes each hint's item beside the person's. */
function withHints(person: EngineAnswers, hints: readonly RememberedField[]): EngineAnswers {
  const file: Record<string, unknown> = {};
  const tables = structuredClone({ ...person.tables }) as Record<string, Record<string, unknown>>;
  for (const { answers } of hints) {
    for (const [key, value] of Object.entries(answers)) if (key !== "tables") file[key] = value;
    for (const [table, own] of Object.entries(answers.tables ?? {})) {
      const into = (tables[table] ??= {});
      for (const [key, value] of Object.entries(own)) {
        into[key] =
          key === "states" || key === "direction"
            ? [...((into[key] as unknown[] | undefined) ?? []), ...(value as unknown[])]
            : value;
      }
    }
  }
  return {
    ...person,
    ...file,
    ...(Object.keys(tables).length > 0 && { tables: tables as Record<string, EngineTableAnswers> }),
  };
}

const rows = (reading: EngineReading) =>
  reading.tables.reduce((sum, { operations }) => sum + operations.length, 0);

/** The fields a prior hint may still be offered for: those of the batch's version that are open and unanswered. */
function kept(prior: RememberedTable, open: EngineOpenField, table: number): RememberedField | undefined {
  return prior.fields.find((f) => {
    // A mark of a proven field says nothing once the field is open.
    if (f.field !== open.field || f.contradicts) return false;
    if (f.field !== "state" || f.mark === "format-changed") return true;
    const state = wordOf(f.answers, table);
    return open.variants.some((v) => wordOf(v.answers, table)?.value === state?.value);
  });
}

export interface FillInput {
  /** The file's own account: its memory says nothing of a table of another (FR 3). Absent — no block is its own. */
  readonly accountId?: string;
  /** The memory of the account for one table; null — none is like it. */
  readonly find: (table: FileTable) => Promise<FoundFormat | null>;
  /** The engine's reading of the same file with other answers. */
  readonly read: (answers: EngineAnswers) => Promise<EngineReading>;
  /** The person's answers the file is read with. */
  readonly person: EngineAnswers;
  /** The reading the person sees, without hints. */
  readonly reading: EngineReading;
  /** What this batch's earlier reading offered: its version stays (FR 5). */
  readonly prior?: readonly RememberedTable[] | undefined;
  /** The most readings with hints: each is a whole reading of the file. */
  readonly reads: number;
  /** The hints could not be read and only the contradictions are told. */
  readonly failed?: (error: unknown) => void;
  /** FR 9: what the hints are compared with; absent — nothing is. */
  readonly history?: Pick<CheckInput, "descriptions" | "currency" | "debt" | "operations" | "previousEnd"> & {
    /** The account could not be read: the hints stay, not checked. */
    readonly failed?: (error: unknown) => void;
  };
}

/** The tables with an operation in a block of another account, of one still open or of a skipped one. */
function notOwn({ tables, blocks }: EngineReading, accountId: string | undefined): number[] {
  const own = new Set(
    blocks.flatMap(({ id, owner }) => (owner.basis !== "open" && owner.value === accountId ? [id] : [])),
  );
  return tables.flatMap(({ firstRecord, operations }) =>
    operations.some(({ block }) => (block ?? null) !== null && !own.has(block!)) ? [firstRecord] : [],
  );
}

/**
 * FR 9 over the hints to be offered; null — nothing is compared: there is no hint, or each is the batch's own and was
 * compared when first offered.
 */
async function checked(
  input: FillInput,
  current: EngineReading,
  accepted: readonly Hint[],
  skip: ReadonlySet<number>,
) {
  const { history, reading, person, prior } = input;
  const priorOf = firstBy(prior ?? [], (p) => p.table);
  const known = (h: Hint) => h.held && priorOf.get(h.table)?.checked !== undefined;
  if (!history || accepted.length === 0) return null;
  // Compared under the hint the person has since answered otherwise: this reading was not.
  const otherwise = (prior ?? []).some((p) =>
    p.fields.some((f) => {
      const key = answerKey(f.field as OpenName);
      const at = (a: EngineAnswers) =>
        (a.tables?.[String(p.table)] as Record<string, unknown> | undefined)?.[key];
      const told = at(person);
      const offered = at(f.answers);
      return told !== undefined && offered !== undefined && !same(told, offered);
    }),
  );
  if (accepted.every(known)) return otherwise ? { checked: false, differs: new Set<CheckedField>() } : null;
  const offers = accepted.map(({ table, field, offer }) => ({ table, field, answers: offer.answers }));
  try {
    return await checkAgainstAccount({ ...history, current, reading, skip, person, offers });
  } catch (error) {
    history.failed?.(error);
    return { checked: false, differs: new Set<CheckedField>() };
  }
}

/**
 * The hints for the open fields of a file (FR 3): each is an answer the engine takes beside the person's own. The reading
 * is not changed. Where the hints refuse the file or lose operations, there are none. Beside them, the fields the file
 * proves against memory, which need no reading.
 */
export async function fillFromMemory(input: FillInput): Promise<readonly RememberedTable[]> {
  const { reading, person } = input;
  if (reading.refused !== null) return [];
  const searches = new Map<string, FoundFormat | null>();
  const headers = (table: EngineTable) => JSON.stringify(table.columns.map((c) => c.header));
  const alike = (t: EngineTable) => `${t.firstRecord}|${headers(t)}`;
  const shown = firstBy(reading.tables, alike);
  const shownAt = firstBy(reading.tables, (t) => t.firstRecord);
  const priorOf = firstBy(input.prior ?? [], (p) => p.table);
  const asked = openIn(reading);
  const search = async (table: EngineTable) => {
    // The file's own looks: a reading with hints shows what memory has just told it.
    const own = shown.get(alike(table));
    const shape = searchedTable(own ?? table);
    const key = JSON.stringify(shape);
    if (!searches.has(key)) {
      if (searches.size >= SEARCHES) return null;
      searches.set(key, await input.find(shape));
    }
    return searches.get(key)!;
  };

  const tables = new Map<number, Omit<RememberedTable, "fields">>();
  const marked = new Map<string, { readonly table: number; readonly field: RememberedField }>();
  const accepted: Hint[] = [];
  const tried = new Set<string>();
  const foreign = new Set<number>(notOwn(reading, input.accountId));
  const headerOf = (t: number, found: FoundFormat) => ({
    table: t,
    format: { id: found.formatId, version: found.version },
    number: found.number,
    similarity: found.similarity,
    changedColumns: found.changed.flatMap((c) => (c.column === null ? [] : [c.column - 1])),
  });
  /** The batch's version only: another one says nothing to this batch (FR 5). */
  const ofBatch = (prior: RememberedTable | undefined, found: FoundFormat | null) =>
    prior && (found?.formatId !== prior.format.id || found.version !== prior.format.version) ? null : found;

  const proven: { readonly table: number; readonly field: RememberedField }[] = [];
  const contradicted = new Map<number, Omit<RememberedTable, "fields">>();
  let unread = false;
  /** Once memory cannot be read, the rest is not asked for, and what was found before stays told. */
  const lastConfirmed = async (table: EngineTable) => {
    if (unread) return null;
    try {
      return await search(table);
    } catch (error) {
      unread = true;
      input.failed?.(error);
      return null;
    }
  };
  for (const table of reading.tables) {
    const t = table.firstRecord;
    const provable = (Object.keys(PROVABLE) as Provable[]).some(
      (name) => factOf(table, name, reading)?.ground === "proof",
    );
    if (foreign.has(t) || !provable) continue;
    const prior = priorOf.get(t);
    // The file is compared with what is confirmed last (FR 2), also when the batch was read with an older version: only
    // the hints are of the batch's version (FR 5). Its own marks stay while the field stays proven and closed.
    const found = await lastConfirmed(table);
    const now = found ? contradictions(table, found, reading, asked) : [];
    const before =
      found && ofBatch(prior, found)
        ? []
        : (prior?.fields ?? []).filter(
            (f) => f.contradicts && !now.some((n) => n.field === f.field) && !asked.has(openAt(t, f.field)),
          );
    const fields = [...before, ...now];
    if (fields.length === 0) continue;
    contradicted.set(t, prior ?? headerOf(t, found!));
    proven.push(...fields.map((field) => ({ table: t, field })));
  }
  const provenOnly = () => {
    const ofTable = allBy(proven, (p) => p.table);
    return [...contradicted.values()]
      .filter((header) => !foreign.has(header.table))
      .map((header) => ({
        ...header,
        fields: (ofTable.get(header.table) ?? []).map((p) => p.field),
      }));
  };

  /** What memory has for the fields open in `current` and not tried yet. */
  const candidates = async (current: EngineReading, underHints: boolean): Promise<Hint[]> => {
    const out: Hint[] = [];
    for (const t of notOwn(current, input.accountId)) foreign.add(t);
    const askedNow = openIn(current);
    const ofTable = allBy(
      current.open.filter((o) => o.field !== "encoding" && o.field !== "delimiter"),
      (o) => o.table,
    );
    const given = allBy(accepted, (h) => h.table);
    for (const [index, table] of current.tables.entries()) {
      const t = table.firstRecord;
      if (foreign.has(t)) continue;
      const fields = index === 0 ? current.open : (ofTable.get(t) ?? []);
      const open = openOf(fields, t, index === 0, person).filter(({ id }) => !tried.has(id));
      if (open.length === 0) continue;
      const prior = priorOf.get(t);
      const found = ofBatch(prior, await search(table));
      if (!prior && !found) continue;
      tables.set(t, prior ?? headerOf(t, found!));
      for (const { open: field, id } of open) {
        tried.add(id);
        const name = field.field as OpenName;
        const before = prior && kept(prior, field, t);
        const recalled = found?.recall[OPEN[name][0]];
        // A mark the batch already shows stays: its version and what it was compared with do (FR 5).
        if (before && before.mark !== "as-previous") {
          marked.set(id, { table: t, field: { field: name, answers: {}, mark: before.mark } });
          continue;
        }
        if (!before && recalled && "empty" in recalled) {
          if (recalled.empty === "format-changed")
            marked.set(id, { table: t, field: { field: name, answers: {}, mark: "format-changed" } });
          continue;
        }
        // The engine asks of a balance column by itself where no variant of the sum names it: the sum's answer would say
        // there is none (FR 4).
        const asksBalance = askedNow.has(openAt(t, "balance"));
        const held = asksBalance ? undefined : found?.held;
        const answers = before?.answers ?? (found && hintOf(field, t, found.recall, held));
        // The batch already offers this answer, under the other field the roles answer.
        if (!before && answers && prior?.fields.some((f) => same(f.answers, answers))) continue;
        if (!answers) continue;
        // The same word means another reading where only the income is signed: the person is asked.
        if (table.plusOnly && answers.tables?.[String(t)]?.direction?.some((a) => a.field === "table"))
          continue;
        const bound = name === "direction" || name === "state";
        const columns =
          before?.columns ?? (bound && recalled && !("empty" in recalled) ? recalled.columns : undefined);
        if (!onItsColumn({ field: name, answers, ...(columns && { columns }) }, table, person)) continue;
        const file = name === "encoding" || name === "delimiter";
        // One roles answer may settle the amount and the balance: it is given once. An equal answer is of this table.
        const beside = given.get(t) ?? [];
        if (answers.tables?.[String(t)]?.roles && beside.some((h) => same(h.offer.answers, answers)))
          continue;
        const offer: RememberedField = {
          field: name,
          answers,
          mark: "as-previous",
          ...(bound && columns && { columns }),
          ...(underHints && { underHints: true as const }),
        };
        const hint = { id, table: t, field: name, of: file ? null : t, offer, held: before !== undefined };
        out.push(hint);
        given.set(t, [...beside, hint]);
      }
    }
    return out;
  };

  let current = reading;
  try {
    for (let reads = 0; ; reads++) {
      const next = await candidates(current, reads > 0);
      // The engine took the batch's own hints before: they alone ask for no reading.
      if (reads >= input.reads || next.every((h) => h.held)) {
        accepted.push(...next.filter((h) => h.held));
        break;
      }
      accepted.push(...next);
      current = await input.read(
        withHints(
          person,
          accepted.map((h) => h.offer),
        ),
      );
      const refused = new Set(current.rejected.map((r) => openAt(r.table, r.field)));
      for (let i = accepted.length - 1; i >= 0; i--) {
        const hint = accepted[i]!;
        if (refused.has(openAt(hint.of, answerKey(hint.field)))) accepted.splice(i, 1);
      }
    }
  } catch (error) {
    // A proven contradiction is told also when the hints cannot be read.
    if (proven.length === 0) throw error;
    input.failed?.(error);
    return provenOnly();
  }
  if (accepted.length > 0 && (current.refused !== null || rows(current) < rows(reading))) return provenOnly();
  const checks = await checked(input, current, accepted, foreign);
  const differing = new Set<number>();
  if (checks) {
    for (let i = accepted.length - 1; i >= 0; i--) {
      const hint = accepted[i]!;
      if (!checks.differs.has(hint.field as CheckedField)) continue;
      differing.add(hint.table);
      accepted.splice(i, 1);
      const { underHints } = hint.offer;
      const offer = { field: hint.field, answers: {}, mark: "differs-this-time" as const };
      marked.set(hint.id, { table: hint.table, field: { ...offer, ...(underHints && { underHints }) } });
    }
    // What was found under other hints may stand on one taken back.
    for (let i = accepted.length - 1; i >= 0; i--)
      if (accepted[i]!.offer.underHints && differing.has(accepted[i]!.table)) accepted.splice(i, 1);
  }
  // Without a reading a field opened by hints is not seen: it stays until the person answers it (FR 5).
  const takenOf = allBy(accepted, (h) => h.table);
  for (const prior of input.prior ?? []) {
    const header = tables.get(prior.table);
    if (!header) continue;
    for (const offer of prior.fields.filter((f) => f.underHints)) {
      const offers = offer.mark === "as-previous";
      // A hint found under one taken back now goes with it; a mark already told anew stays as told.
      if (offers ? differing.has(prior.table) : marked.has(`${prior.table}|${offer.field}`)) continue;
      const field = offer.field as OpenName;
      const own: Record<string, unknown> = { ...person.tables?.[String(prior.table)] };
      // A state is one word of the list.
      const word = field === "state" ? wordOf(offer.answers, prior.table)?.value : undefined;
      const answered =
        word === undefined
          ? own[answerKey(field)] !== undefined
          : (person.tables?.[String(prior.table)]?.states ?? []).some((s) => s.value === word);
      const taken = offers && takenOf.get(prior.table)?.some((h) => same(h.offer.answers, offer.answers));
      const shownTable = shownAt.get(prior.table);
      if (
        onItsColumn(offer, shownTable, person) &&
        !answered &&
        !taken &&
        !tried.has([prior.table, field, word].filter((x) => x !== undefined).join("|"))
      ) {
        const held = { id: "", table: prior.table, field, of: prior.table, offer, held: true };
        accepted.push(held);
        takenOf.set(prior.table, [...(takenOf.get(prior.table) ?? []), held]);
      }
    }
  }

  for (const [t, header] of contradicted) if (!tables.has(t)) tables.set(t, header);
  const [hinted, marks, facts] = [
    allBy(accepted, (h) => h.table),
    allBy(marked.values(), (m) => m.table),
    allBy(proven, (p) => p.table),
  ];
  return [...tables.values()]
    .filter((header) => !foreign.has(header.table))
    .map((header) => {
      const offered = [
        ...(hinted.get(header.table) ?? []).map((h) => h.offer),
        ...(marks.get(header.table) ?? []).map((m) => m.field),
      ];
      const own = (facts.get(header.table) ?? []).map((p) => p.field);
      return {
        ...header,
        // FR 9 speaks of the hints alone.
        ...(checks && offered.length > 0 && { checked: checks.checked }),
        fields: [...offered, ...own],
      };
    })
    .filter((entry) => entry.fields.length > 0);
}
