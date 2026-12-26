// The descriptions as objects. The parser is strict: a line that is not of the shape stops the load, never acts in part.
import { DATE_ORDERS, type DateOrder } from "../dates/parse.ts";
import { DECIMAL_MARKS, type DecimalMark } from "../numbers/parse.ts";
import type { AmountColumns, ColumnIndex } from "../search/enumerate.ts";
import { PROFILE_LINES } from "./data.ts";
import { ENABLED } from "./enabled.ts";

export type ProfileDirection = "as-marked" | "reversed";

export interface Profile {
  readonly id: string;
  readonly institution: string;
  readonly country: string;
  /** As the bank prints them. */
  readonly headers: readonly string[];
  readonly primaryDate: number | null;
  readonly amount: AmountColumns | null;
  readonly balance: ColumnIndex | null;
  readonly dateOrder: DateOrder | null;
  readonly number: DecimalMark | null;
  readonly direction: ProfileDirection | null;
  /** «confirmed»: read off a document or a sample file; «memory»: nobody has seen it written. */
  readonly confidence: "confirmed" | "memory";
}

export function parseProfiles(text: string): readonly Profile[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map(parseProfile);
}

function parseProfile(line: string): Profile {
  const fail = (): never => {
    throw new Error(`Bad bank format description: ${line.slice(0, 60)}`);
  };
  const fields: unknown = JSON.parse(line);
  if (!Array.isArray(fields) || fields.length !== 11) return fail();
  const [id, institution, country, headers, date, amount, balance, order, number, direction, confidence] =
    fields as unknown[];
  const text = (value: unknown): string => (typeof value === "string" && value !== "" ? value : fail());
  if (!Array.isArray(headers) || !headers.every((header) => typeof header === "string")) return fail();
  const column = (value: unknown): number =>
    Number.isInteger(value) && (value as number) >= 0 && (value as number) < headers.length
      ? (value as number)
      : fail();
  const columns = (value: unknown): AmountColumns => {
    if (!Array.isArray(value)) return column(value);
    const [out, into] = value.map(column);
    return value.length === 2 && out !== into ? { out: out!, in: into! } : fail();
  };
  const oneOf = <T extends string>(value: unknown, list: readonly T[]): T =>
    list.includes(value as T) ? (value as T) : fail();
  const may = <T>(value: unknown, read: (value: unknown) => T): T | null =>
    value === null ? null : read(value);
  return Object.freeze({
    id: text(id),
    institution: text(institution),
    country: text(country),
    headers: Object.freeze(headers as string[]),
    primaryDate: may(date, column),
    amount: may(amount, columns),
    balance: may(balance, column),
    dateOrder: may(order, (value) => oneOf(value, DATE_ORDERS)),
    number: may(number, (value) => oneOf(value, DECIMAL_MARKS)),
    direction: may(direction, (value) => oneOf(value, ["as-marked", "reversed"] as const)),
    confidence: oneOf(confidence, ["confirmed", "memory"] as const),
  });
}

export const PROFILES: readonly Profile[] = parseProfiles(PROFILE_LINES);

const enabled: ReadonlySet<string> = new Set(ENABLED);

export const ENABLED_PROFILES: readonly Profile[] = PROFILES.filter(({ id }) => enabled.has(id));
