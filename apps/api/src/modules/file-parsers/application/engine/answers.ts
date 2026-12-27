// The person's answers at the boundary (ENG-08 FR 6, FR 9): their shape is checked, and one that no longer fits is
// listed as rejected and read without, never thrown and never dropped in silence.
import { Decimal, DomainError } from "@willowsum/domain-kernel";

import type { TableAnswers } from "../../domain/engine/index.ts";
import { plain } from "./plain.ts";
import type { EngineAnswers, EngineRejected, EngineTableAnswers } from "./types.ts";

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
const listOf =
  (check: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every(check);
const decimal: Check = (value) => typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value);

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
  debited: listOf(shaped({ record: index, value: decimal })),
  direction: listOf(shaped({ field: oneOf("table", "type", "row"), value: text })),
  feeIncluded: oneOf(true, false),
} satisfies Record<keyof EngineTableAnswers, Check>;

export const TABLE_ANSWER_KEYS = Object.keys(TABLE_FIELDS) as (keyof EngineTableAnswers)[];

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
        if (!fits && value !== undefined) refuse(field, table);
        return fits;
      }),
    );
  }
  // `plain` leaves out what was not given.
  return plain<EngineAnswers>({
    encoding: taken(given["encoding"], "encoding", text) as string | undefined,
    delimiter: taken(given["delimiter"], "delimiter", text) as string | undefined,
    oldYear: taken(given["oldYear"], "oldYear", index) as number | undefined,
    accounts: {
      split: taken(split, "split", oneOf("one", "several")) as "one" | "several" | undefined,
      owners: taken(owners, "owners", (value) => record(value) && Object.values(value).every(text)) as
        Record<string, string> | undefined,
    },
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

/**
 * The answers that read together: all of them when they do, else one added at a time in `TABLE_ANSWER_KEYS` order, a
 * list item by item, each refused one listed. `read` throws for an answer that does not fit what the file holds.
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
  } catch {
    let kept: EngineTableAnswers = {};
    let value = read(kept);
    for (const field of TABLE_ANSWER_KEYS) {
      const given = own[field];
      if (given === undefined) continue;
      const items = Array.isArray(given) ? given.map((item) => [item]) : [given];
      for (const item of items) {
        const before = kept[field] as unknown;
        const next = {
          ...kept,
          [field]: Array.isArray(item) ? [...((before as unknown[]) ?? []), ...item] : item,
        };
        try {
          value = read(next);
          kept = next;
        } catch (error) {
          rejected.push({ code: codeOf(error), table, field });
        }
      }
    }
    return { value, kept };
  }
}

export const codeOf = (error: unknown): string =>
  error instanceof DomainError ? error.code : "ANSWER_INVALID";
