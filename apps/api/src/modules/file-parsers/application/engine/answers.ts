// The person's answers at the boundary (ENG-08 FR 6, FR 9): their shape is checked, and one that no longer fits is
// listed as rejected and read without, never thrown and never dropped in silence.
import { AMOUNT_MAX_INTEGER_DIGITS, AMOUNT_MAX_SCALE, Decimal, DomainError } from "@willowsum/domain-kernel";

import {
  DATE_ORDERS,
  DECIMAL_MARKS,
  STATE_MEANINGS,
  TEXT_ENCODINGS,
  type DirectionAnswer,
  type TableAnswers,
} from "../../domain/engine/index.ts";
import { plain } from "./plain.ts";
import type { EngineAnswers, EngineBalance, EngineRejected, EngineTableAnswers } from "./types.ts";

type Check = (value: unknown) => boolean;

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text: Check = (value) => typeof value === "string";
const index: Check = (value) => Number.isInteger(value) && (value as number) >= 0;
const textOrNull: Check = (value) => value === null || text(value);
const oneOf =
  (...values: readonly unknown[]): Check =>
  (value) =>
    values.includes(value);
const shaped =
  (fields: Readonly<Record<string, Check>>): Check =>
  (value) =>
    record(value) && Object.entries(fields).every(([key, check]) => check(value[key]));
/** A longer list is no answer of a person, and every item costs work. */
export const ANSWER_LIST_MAX = 1000;
const listOf =
  (check: Check): Check =>
  (value) =>
    Array.isArray(value) && value.length <= ANSWER_LIST_MAX && value.every(check);
const isoDate: Check = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString().startsWith(value);
/** An account of the app or «skip»: an id, never free text. */
const id: Check = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const decimal: Check = (value) => typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value);

const amount: Check = (value) => {
  const parts = typeof value === "string" ? /^-?(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value) : null;
  return (
    parts !== null &&
    parts[1]!.length <= AMOUNT_MAX_INTEGER_DIGITS &&
    (parts[2]?.length ?? 0) <= AMOUNT_MAX_SCALE
  );
};
const balance: Check = (value) =>
  record(value) &&
  Object.keys(value).every((key) => key === "closing" || key === "opening") &&
  amount(value["closing"]) &&
  (value["opening"] === undefined || amount(value["opening"]));

/** In the order they are tried: an answer about amounts is read once the columns are settled. */
const TABLE_FIELDS = {
  moneyOrDebt: oneOf("money", "debt"),
  roles: shaped({
    amount: (value) => index(value) || shaped({ out: index, in: index })(value),
    balance: (value) => value === null || index(value),
  }),
  number: text,
  states: listOf(shaped({ value: text, meaning: text })),
  recordClasses: listOf(shaped({ record: index, value: text })),
  dateOrder: text,
  year: index,
  primaryDate: index,
  currency: (value) =>
    shaped({ kind: oneOf("one"), code: text })(value) ||
    shaped({ kind: oneOf("by-row"), rest: textOrNull })(value),
  debited: listOf(
    shaped({ record: index, value: decimal, rateDate: (value) => value === undefined || isoDate(value) }),
  ),
  direction: listOf(shaped({ field: oneOf("table", "type", "row"), value: text })),
  feeIncluded: oneOf(true, false),
} satisfies Record<keyof EngineTableAnswers, Check>;

export const TABLE_ANSWER_KEYS = Object.keys(TABLE_FIELDS) as (keyof EngineTableAnswers)[];

/** The words an answer may be, for whoever tells an answer outside the file: any other word may be of the file. */
export const ANSWER_CODES = {
  moneyOrDebt: ["money", "debt"],
  split: ["one", "several"],
  number: DECIMAL_MARKS,
  dateOrder: DATE_ORDERS,
  encoding: TEXT_ENCODINGS,
  meaning: STATE_MEANINGS,
  recordClass: ["operation", "balance", "total"],
  directionField: ["table", "type", "row"] satisfies readonly DirectionAnswer["field"][],
  directionValue: ["as-marked", "reversed", "in", "out"] satisfies readonly DirectionAnswer["value"][],
} as const satisfies Record<string, readonly string[]>;

/** The answers that have the shape asked for; every other part is rejected. */
export function shapedAnswers(given: unknown, rejected: EngineRejected[]): EngineAnswers {
  const refuse = (field: string, table: number | null = null) =>
    rejected.push({ code: "ANSWER_SHAPE", table, field });
  const taken = (from: unknown, field: string, check: Check): unknown => {
    if (from === undefined || check(from)) return from;
    refuse(field);
    return undefined;
  };
  if (!record(given)) {
    if (given !== undefined) refuse("answers");
    return {};
  }
  const accounts = record(taken(given["accounts"], "accounts", record)) ? given["accounts"] : {};
  const { split, owners } = accounts as Record<string, unknown>;
  const tables: Record<string, EngineTableAnswers> = {};
  for (const [key, own] of Object.entries((taken(given["tables"], "tables", record) ?? {}) as object)) {
    const table = Number(key);
    if (!record(own) || !index(table)) {
      refuse("tables");
      continue;
    }
    tables[key] = Object.fromEntries(
      Object.entries(own).filter(([field, value]) => {
        const check = (TABLE_FIELDS as Record<string, Check>)[field];
        const fits =
          value !== undefined && check !== undefined && Object.hasOwn(TABLE_FIELDS, field) && check(value);
        // A key of the caller's own is not told back.
        if (!fits && value !== undefined) {
          refuse(Object.hasOwn(TABLE_FIELDS, field) ? field : "unknown", table);
        }
        return fits;
      }),
    );
  }
  // `plain` leaves out what was not given.
  return plain<EngineAnswers>({
    encoding: taken(given["encoding"], "encoding", text) as string | undefined,
    delimiter: taken(given["delimiter"], "delimiter", text) as string | undefined,
    oldYear: taken(given["oldYear"], "oldYear", (value) => index(value) || listOf(index)(value)) as
      number | number[] | undefined,
    accounts: {
      split: taken(split, "split", oneOf("one", "several")) as "one" | "several" | undefined,
      owners: taken(owners, "owners", (value) => record(value) && Object.values(value).every(id)) as
        Record<string, string> | undefined,
    },
    balance: taken(given["balance"], "balance", balance) as EngineBalance | undefined,
    tables,
  });
}

/** One table's answers as the search takes them. */
export function searchAnswers(table: number, own: EngineTableAnswers, oldYear?: number): TableAnswers {
  const { debited, recordClasses, ...rest } = own;
  delete (rest as { moneyOrDebt?: unknown }).moneyOrDebt;
  return {
    ...rest,
    table,
    ...(oldYear !== undefined && { oldYear }),
    ...(recordClasses && { recordClasses: recordClasses as TableAnswers["recordClasses"] & object }),
    ...(debited && {
      debited: debited.map(({ record, value, rateDate }) => ({
        record,
        value: new Decimal(value),
        ...(rateDate && { rateDate }),
      })),
    }),
  };
}

/** After so many refused items the rest is not tried: each try is a whole search. */
const MAX_REFUSED = 5;

/**
 * The answers that read together: all of them when they do, else one field added at a time in `TABLE_ANSWER_KEYS`
 * order, a list halved until its refused items are found, each one listed. `read` throws a `DomainError` for an answer
 * that does not fit what the file holds; anything else it throws is a fault and passes on.
 */
export function fitting<T>(
  table: number,
  own: EngineTableAnswers,
  read: (answers: EngineTableAnswers) => T,
  rejected: EngineRejected[],
): { readonly value: T; readonly kept: EngineTableAnswers } {
  if (Object.keys(own).length === 0) return { value: read(own), kept: own };
  try {
    return { value: read(own), kept: own };
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
  }
  let kept: EngineTableAnswers = {};
  let value = read(kept);
  let refused = 0;
  let last = "ANSWER_INVALID";
  for (const field of TABLE_ANSWER_KEYS) {
    const given = own[field] as unknown;
    if (given === undefined) continue;
    const parts: unknown[] = [given];
    while (parts.length > 0) {
      const part = parts.shift();
      const list = Array.isArray(part) ? (part as unknown[]) : null;
      const reject = (code: string) => {
        for (let i = 0; i < (list?.length ?? 1); i++) rejected.push({ code, table, field });
      };
      if (refused >= MAX_REFUSED) {
        reject(last);
        continue;
      }
      const before = (kept as Record<string, unknown>)[field] as unknown[] | undefined;
      const next = { ...kept, [field]: list ? [...(before ?? []), ...list] : part };
      try {
        value = read(next);
        kept = next;
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        if (list && list.length > 1) {
          const half = Math.ceil(list.length / 2);
          parts.unshift(list.slice(0, half), list.slice(half));
        } else {
          refused++;
          last = codeOf(error);
          reject(last);
        }
      }
    }
  }
  return { value, kept };
}

export const codeOf = (error: unknown): string =>
  error instanceof DomainError ? error.code : "ANSWER_INVALID";
