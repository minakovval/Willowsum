// ENG-08@engine FR 6, FR 7, FR 13: the person's answers to the new engine's open fields, as kept with a file. Pure: how
// a new answer is laid over the kept ones, which of them it reopens, and how a change is told without a word of the file.
import { isCurrencyCode } from "@willowsum/domain-kernel";

import {
  ANSWER_CODES,
  shapedAnswers,
  TABLE_ANSWER_KEYS,
  type EngineAnswers,
  type EngineReading,
  type EngineRejected,
  type EngineTableAnswers,
} from "../../file-parsers/index.ts";

/** One answer by its place: a table's (by its first record), or one of the whole file (`table` null). */
export interface AnswerField {
  readonly table: number | null;
  readonly field: string;
}

export const FILE_ANSWER_KEYS = ["encoding", "delimiter", "oldYear", "split", "owners", "balance"] as const;

export interface AnswersChange {
  /** Already of the asked shape (`shapedAnswers`). */
  readonly set?: EngineAnswers;
  readonly clear?: readonly AnswerField[];
}

/** Answers that cannot be taken as sent: places and codes only, never a value. Nothing is written. */
export class AnswersRefused extends Error {
  readonly errors: readonly { readonly path: string; readonly issue: string }[];

  constructor(errors: readonly { readonly path: string; readonly issue: string }[]) {
    super("Answers refused");
    this.name = "AnswersRefused";
    this.errors = errors;
  }
}

/** The kept answers of one file, serialised, are never longer. */
export const ANSWERS_MAX_BYTES = 512 * 1024;

/** The answers as sealed: the only way to the stored bytes, so the bound holds for every one of them. */
export function answersPlain(answers: EngineAnswers): Uint8Array {
  const plain = new TextEncoder().encode(JSON.stringify(answers));
  if (plain.length > ANSWERS_MAX_BYTES)
    throw new AnswersRefused([{ path: "answers", issue: "ANSWERS_TOO_LARGE" }]);
  return plain;
}

/** The purpose the answers are sealed under: the file of the batch, so they outlive a parse. */
export const engineAnswersPurpose = (batchFileId: string) =>
  `engine-answers:${batchFileId.replaceAll("-", "")}`;

/** An answer of a column, a sign, a date or a fee holds only while what it was given for stands (FR 7). */
const DEPENDENTS: Readonly<Record<string, readonly (keyof EngineTableAnswers)[]>> = {
  roles: ["number", "direction", "feeIncluded", "debited"],
  moneyOrDebt: ["direction"],
  primaryDate: ["dateOrder", "year"],
  dateOrder: ["year"],
  currency: ["debited"],
};

type Values = Map<string, AnswerField & { readonly value: unknown }>;

const at = (table: number | null, field: string) => `${table ?? ""}|${field}`;

/** Every answer by its place. */
function flat(answers: EngineAnswers): Values {
  const out: Values = new Map();
  const put = (table: number | null, field: string, value: unknown) => {
    if (value !== undefined) out.set(at(table, field), { table, field, value });
  };
  put(null, "encoding", answers.encoding);
  put(null, "delimiter", answers.delimiter);
  put(null, "oldYear", answers.oldYear);
  put(null, "split", answers.accounts?.split);
  put(null, "owners", answers.accounts?.owners);
  put(null, "balance", answers.balance);
  for (const [key, own] of Object.entries(answers.tables ?? {}))
    for (const field of TABLE_ANSWER_KEYS) put(Number(key), field, own[field]);
  return out;
}

function nested(values: Values): EngineAnswers {
  const file: Record<string, unknown> = {};
  const accounts: Record<string, unknown> = {};
  const tables: Record<string, Record<string, unknown>> = {};
  for (const { table, field, value } of values.values()) {
    if (table !== null) (tables[String(table)] ??= {})[field] = value;
    else if (field === "split" || field === "owners") accounts[field] = value;
    else file[field] = value;
  }
  return {
    ...file,
    ...(Object.keys(accounts).length > 0 && { accounts }),
    ...(Object.keys(tables).length > 0 && { tables }),
  } as EngineAnswers;
}

/** Equal whatever the order of the keys. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)))
      : inner,
  );

interface Item {
  readonly value?: unknown;
  readonly record?: number;
  readonly field?: string;
  readonly type?: string;
  readonly row?: number;
}

/** What tells one item of a list answer from another; a list not here is replaced whole. */
const IDENTITY: Readonly<Record<string, (item: Item) => string>> = {
  states: (item) => String(item.value),
  recordClasses: (item) => String(item.record),
  debited: (item) => String(item.record),
  direction: (item) =>
    item.field === "type" ? `type:${item.type}` : item.field === "row" ? `row:${item.row}` : "table",
};

/** `given` laid over `kept`: a list by the identity of its items, the owners by block, anything else replaced. */
function merged(field: string, kept: unknown, given: unknown): unknown {
  if (kept === undefined) return given;
  if (field === "owners") return { ...(kept as object), ...(given as object) };
  const identity = IDENTITY[field];
  if (!identity) return given;
  const items = new Map((kept as Item[]).map((item) => [identity(item), item]));
  for (const item of given as Item[]) items.set(identity(item), item);
  return [...items.values()];
}

/** What of `given` is not already kept; undefined — the answer only repeats the kept one. */
function fresh(field: string, kept: unknown, given: unknown): unknown {
  if (kept === undefined) return given;
  const identity = IDENTITY[field];
  if (!identity) return canonical(kept) === canonical(given) ? undefined : given;
  const items = new Map((kept as Item[]).map((item) => [identity(item), canonical(item)]));
  const news = (given as Item[]).filter((item) => items.get(identity(item)) !== canonical(item));
  return news.length > 0 ? news : undefined;
}

/** The fields a change of this one reopens. */
function dependentsOf(values: Values, { table, field }: AnswerField): readonly AnswerField[] {
  if (table !== null) return (DEPENDENTS[field] ?? []).map((own) => ({ table, field: own }));
  // Another reading of the bytes: the tables, their rows and the accounts in them are other ones.
  if (field === "encoding" || field === "delimiter")
    return [...values.values()].filter(
      (one) => one.table !== null || ["split", "owners"].includes(one.field),
    );
  return field === "split" ? [{ table: null, field: "owners" }] : [];
}

/**
 * The kept answers with a person's change (FR 6, FR 7): `clear` first, then `set`. Every answer that depends on a changed
 * one is dropped and told in `reopened`, unless the change itself answers it anew; repeating a kept value is no answer
 * (a variant given back carries the earlier ones). Everything else stays, another table's always.
 */
export function withAnswer(
  stored: EngineAnswers,
  change: AnswersChange,
): { readonly answers: EngineAnswers; readonly reopened: readonly AnswerField[] } {
  const before = flat(stored);
  const given = flat(change.set ?? {});
  const next: Values = new Map(before);
  const changed: AnswerField[] = [];
  for (const { table, field } of change.clear ?? []) {
    if (next.delete(at(table, field))) changed.push({ table, field });
  }
  for (const [key, { table, field, value }] of given) {
    const made = merged(field, next.get(key)?.value, value);
    if (canonical(made) === canonical(next.get(key)?.value)) continue;
    next.set(key, { table, field, value: made });
    changed.push({ table, field });
  }
  const reopened = new Map<string, AnswerField>();
  for (const one of changed) {
    // The loop reaches the dependents of a dropped dependent too: `changed` grows.
    for (const { table, field } of dependentsOf(before, one)) {
      const key = at(table, field);
      const kept = before.get(key)?.value;
      if (kept === undefined || reopened.has(key)) continue;
      const own = given.get(key);
      const anew = own === undefined ? undefined : fresh(field, kept, own.value);
      if (anew === undefined) {
        next.delete(key);
        reopened.set(key, { table, field });
        changed.push({ table, field });
      } else next.set(key, { table, field, value: anew });
    }
  }
  const answers = nested(next);
  // Merged lists may outgrow the reader's bound, which would drop them in silence at the next parse.
  const rejected: EngineRejected[] = [];
  shapedAnswers(answers, rejected);
  if (rejected.length > 0)
    throw new AnswersRefused(
      rejected.map(({ table, field, code: issue }) => ({ path: `${table ?? "file"}.${field}`, issue })),
    );
  return { answers, reopened: [...reopened.values()] };
}

/** The kept answers without the ones the reading could not use; `dropped` — those that were there. */
export function without(
  answers: EngineAnswers,
  refused: readonly AnswerField[],
): { readonly answers: EngineAnswers; readonly dropped: readonly AnswerField[] } {
  const values = flat(answers);
  const dropped = new Map<string, AnswerField>();
  for (const { table, field } of refused) {
    // An unknown table takes all of its answers: by its keys, never by a walk over every table's.
    const keys = field === "tables" ? TABLE_ANSWER_KEYS.map((own) => at(table, own)) : [at(table, field)];
    for (const key of keys) {
      const one = values.get(key);
      if (!one) continue;
      values.delete(key);
      dropped.set(key, { table: one.table, field: one.field });
    }
  }
  return { answers: nested(values), dropped: [...dropped.values()] };
}

/** `without`, and the owners with a dropped debited sum: its row may be all that made a block, and the numbers move. */
function withoutOwners(answers: EngineAnswers, refused: readonly AnswerField[]) {
  const left = without(answers, refused);
  return left.dropped.some(({ field }) => field === "debited")
    ? without(answers, [...refused, { table: null, field: "owners" }])
    : left;
}

type Blocks = Pick<EngineReading, "tables" | "report">;

/** The first and the last row of each block, the rows not read among them. */
function edges({ tables, report }: Blocks): ReadonlyMap<string, readonly [number, number]> {
  const out = new Map<string, readonly [number, number]>();
  for (const { block, record } of [...tables.flatMap(({ operations }) => operations), ...report]) {
    if (block === null) continue;
    const [first, last] = out.get(String(block)) ?? [record, record];
    out.set(String(block), [Math.min(first, record), Math.max(last, record)]);
  }
  return out;
}

/**
 * ENG-05@engine FR 12: an owner is given to a block by its number, and a row that becomes an operation may make a block
 * and move the numbers. The owners are asked again where a number they name is now of other rows, and where there is one
 * account more.
 */
export function reopenedByBlocks(answers: EngineAnswers, before: Blocks, after: Blocks) {
  const [was, now] = [edges(before), edges(after)];
  const given = Object.keys(answers.accounts?.owners ?? {});
  const moved =
    given.some((id) => was.has(id) && canonical(was.get(id)) !== canonical(now.get(id))) ||
    (given.length > 0 && [...now.keys()].some((id) => !was.has(id)));
  return without(answers, moved ? [{ table: null, field: "owners" }] : []);
}

const tableKeys = (answers: EngineAnswers) => Object.keys(answers.tables ?? {}).map(Number);

/** What the engine is told of a file's account: the currency chosen for it, and whether it holds money or a debt. */
export interface AccountTold {
  readonly currency: string | null;
  readonly holds: "debt" | "money" | null;
}

/**
 * ENG-05@engine FR 10: another chosen currency reopens every table's currency and what was typed in it. ENG-08@engine
 * FR 7: an account of another kind reopens the answer of the kind and the sign that depends on it; an account of the
 * kind already answered is no other one. The balance typed for the file is reopened by either: it is a sum in the old
 * currency, and a debt's has another sign.
 */
export const reopenedByAccount = (answers: EngineAnswers, was: AccountTold, now: AccountTold) => {
  const otherKind = (answered: AccountTold["holds"]) =>
    was.holds !== now.holds && (was.holds ?? answered) !== now.holds;
  const otherCurrency = was.currency !== now.currency;
  const answered =
    tableKeys(answers)
      .map((t) => answers.tables![t]!.moneyOrDebt)
      .find(Boolean) ?? null;
  return withoutOwners(answers, [
    ...tableKeys(answers).flatMap((table) => {
      const kind = otherKind(answers.tables![table]!.moneyOrDebt ?? null);
      return [
        ...(otherCurrency ? ["currency", ...DEPENDENTS["currency"]!] : []),
        ...(kind ? ["moneyOrDebt", ...DEPENDENTS["moneyOrDebt"]!, "debited"] : []),
      ].map((field) => ({ table, field }));
    }),
    ...(otherCurrency || otherKind(answered) ? [{ table: null, field: "balance" }] : []),
  ]);
};

/** The column each table's amounts were read from: numbers of columns only. */
export interface TableColumn {
  readonly table: number;
  readonly column: EngineReading["tables"][number]["roles"]["amount"];
}

export const amountColumns = (tables: EngineReading["tables"]): TableColumn[] =>
  tables.map(({ firstRecord, roles }) => ({ table: firstRecord, column: roles.amount }));

/** Whether any kept answer of a table would reopen with another amount column. */
export const dependsOnAmountColumn = (answers: EngineAnswers): boolean =>
  Object.values(answers.tables ?? {}).some((own) =>
    DEPENDENTS["roles"]!.some((key) => own[key] !== undefined),
  );

/** ENG-05@engine FR 10: a table now read from another amount column than `before` loses the answers on the column. */
export function reopenedByColumns(
  answers: EngineAnswers,
  before: readonly TableColumn[],
  after: EngineReading["tables"],
) {
  const now = new Map(amountColumns(after).map(({ table, column }) => [table, canonical(column)]));
  const moved = before.filter(({ table, column }) => now.has(table) && now.get(table) !== canonical(column));
  return withoutOwners(
    answers,
    moved.flatMap(({ table }) => DEPENDENTS["roles"]!.map((field) => ({ table, field }))),
  );
}

/** A word only where it is one the field knows; any other may be a word or a number of the file. */
const known = (words: keyof typeof ANSWER_CODES, value: unknown): string =>
  (ANSWER_CODES[words] as readonly unknown[]).includes(value) ? (value as string) : "other";
const small = (value: unknown, from = 0, to = 100_000): string =>
  Number.isInteger(value) && (value as number) >= from && (value as number) <= to ? String(value) : "other";
const year = (value: unknown) => small(value, 1900, 2200);
const column = (value: unknown): string =>
  typeof value === "object" && value !== null
    ? `out:${small((value as { out: unknown }).out)}/in:${small((value as { in: unknown }).in)}`
    : value === null
      ? "none"
      : small(value);
const DELIMITERS: Readonly<Record<string, string>> = {
  ",": "comma",
  ";": "semicolon",
  "\t": "tab",
  "|": "pipe",
};
const account = (value: unknown): string =>
  typeof value === "string" &&
  /^(?:skip|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(value)
    ? value
    : "other";
const counted = (items: readonly unknown[], codes: readonly string[]) =>
  `count=${items.length}${codes.length > 0 ? `;${[...new Set(codes)].sort().join(",")}` : ""}`;

/** An answer as the audit tells it: columns, codes, meanings, app ids, years and counts — nothing of the file. */
function described(field: string, value: unknown): string {
  const items = value as readonly Record<string, unknown>[];
  switch (field) {
    case "roles": {
      const { amount, balance } = value as { amount: unknown; balance: unknown };
      return `amount=${column(amount)},balance=${column(balance)}`;
    }
    case "primaryDate":
      return small(value);
    case "year":
      return year(value);
    case "oldYear":
      return [value].flat().map(year).slice(0, 20).join(",");
    case "delimiter":
      return DELIMITERS[value as string] ?? "other";
    case "feeIncluded":
      return value === true ? "true" : "false";
    case "states":
      return counted(
        items,
        items.map((item) => known("meaning", item["meaning"])),
      );
    case "recordClasses":
      return counted(
        items,
        items.map((item) => known("recordClass", item["value"])),
      );
    // ENG-07@engine FR 16: the bank's balance is never told, only that it was typed.
    case "balance":
      return "typed";
    // A typed sum: only that it was typed (FR 13).
    case "debited":
      return counted(items, []);
    case "direction":
      return counted(
        items,
        items.map(
          (item) => `${known("directionField", item["field"])}:${known("directionValue", item["value"])}`,
        ),
      );
    case "currency": {
      const currency = value as { kind: string; code?: unknown; rest?: unknown };
      const named = currency.kind === "one" ? currency.code : currency.rest;
      const shown = typeof named === "string" && isCurrencyCode(named) ? named : null;
      return currency.kind === "one" ? `one:${shown ?? "other"}` : `by-row${shown ? `:${shown}` : ""}`;
    }
    case "owners": {
      const all = Object.entries(value as Record<string, unknown>);
      const shown = all
        .slice(0, 8)
        .map(([block, owner]) => `${/^\d{1,4}$/.test(block) ? block : "other"}=${account(owner)}`);
      return [...shown, ...(all.length > 8 ? [`more=${all.length - 8}`] : [])].join(",");
    }
    case "moneyOrDebt":
    case "split":
    case "number":
    case "dateOrder":
    case "encoding":
      return known(field, value);
    default:
      return "other";
  }
}

/** How many items of a list or of the owners differ: their codes alone may read the same before and after. */
function changedItems(field: string, old: unknown, now: unknown): string {
  const identity = IDENTITY[field];
  if ((!identity && field !== "owners") || old === undefined || now === undefined) return "";
  const keyed = (value: unknown) =>
    new Map<string, string>(
      identity
        ? (value as Item[]).map((item) => [identity(item), canonical(item)])
        : Object.entries(value as Record<string, string>),
    );
  const [a, b] = [keyed(old), keyed(now)];
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter((key) => a.get(key) !== b.get(key));
  return `;changed=${changed.length}`;
}

/** The audit's ceiling of changes of one entry, less one for the rest. */
const AUDIT_ITEMS = 199;

export interface AnswerAudit {
  readonly field: string;
  readonly before: string | null;
  readonly after: string | null;
}

/** One change per answer that changed or was reopened (FR 13). */
export function auditedAnswers(
  stored: EngineAnswers,
  made: EngineAnswers,
  reopened: readonly AnswerField[],
): readonly AnswerAudit[] {
  const [was, is] = [flat(stored), flat(made)];
  const again = new Set(reopened.map(({ table, field }) => at(table, field)));
  const places = new Map<string, AnswerField>([...was, ...is]);
  for (const one of reopened) places.set(at(one.table, one.field), one);
  const changes = [...places].flatMap(([key, { table, field }]) => {
    const [old, now] = [was.get(key)?.value, is.get(key)?.value];
    if (!again.has(key) && canonical(old) === canonical(now)) return [];
    return [
      {
        field: `files.answers.${table === null ? "file" : `t${small(table, 0, 9_999_999)}`}.${field}`,
        before: old === undefined ? null : described(field, old),
        after: again.has(key)
          ? "reopened"
          : now === undefined
            ? null
            : described(field, now) + changedItems(field, old, now),
      },
    ];
  });
  if (changes.length <= AUDIT_ITEMS) return changes;
  return [
    ...changes.slice(0, AUDIT_ITEMS),
    { field: "files.answers.more", before: null, after: String(changes.length - AUDIT_ITEMS) },
  ];
}
