// The stored value of a cell as text (ENG-13 FR 1): what the bank saved, not what the screen shows.
import { Decimal } from "@willowsum/domain-kernel";

import type { Shows } from "./styles.ts";

export const CELL_KINDS = {
  empty: 0,
  text: 1,
  number: 2,
  date: 3,
  time: 4,
  boolean: 5,
  error: 6,
  /** A formula with no stored value: its text is the formula, never empty or zero (ENG-13 FR 6). */
  formula: 7,
} as const;

export type CellKind = (typeof CELL_KINDS)[keyof typeof CELL_KINDS];

export interface Value {
  readonly text: string;
  readonly kind: CellKind;
}

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d{1,3})?$/;
/** A number as a program writes it is far shorter. */
const MAX_NUMBER_CHARS = 100;
const LAST_SERIAL = 2_958_465;
const DAY_SECONDS = 86_400;

const two = (n: number): string => String(n).padStart(2, "0");

const clockOf = (seconds: number): string =>
  `${two(Math.floor(seconds / 3600))}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;

const dayOf = (epoch: number, days: number): string =>
  new Date(epoch + days * DAY_SECONDS * 1000).toISOString().slice(0, 10);

/** A serial of the 1900 or 1904 system as a date or a time; null where it names none. */
function dateOf(serial: Decimal, shows: Exclude<Shows, null>, date1904: boolean): Value | null {
  if (serial.isNegative() || serial.gt(LAST_SERIAL - (date1904 ? 1462 : 0))) return null;
  // Rounding to the second may carry into the next day.
  const total = Number(serial.times(DAY_SECONDS).toFixed(0));
  const days = Math.floor(total / DAY_SECONDS);
  const seconds = total % DAY_SECONDS;
  if (shows === "elapsed" && days > 0) return null;
  if (days === 0 && (shows !== "date" || (!date1904 && seconds > 0))) {
    return { text: clockOf(seconds), kind: CELL_KINDS.time };
  }
  // The 1900 system counts a 29.02.1900 that never was: no date is made of it, nor of day zero.
  if (!date1904 && (days === 0 || days === 60)) return null;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, days < 60 ? 31 : 30);
  const date = dayOf(epoch, days);
  return { text: seconds === 0 ? date : `${date} ${clockOf(seconds)}`, kind: CELL_KINDS.date };
}

/** A number rounded to 15 significant digits and written plainly; what is no number stays as stored. */
export function numberValue(raw: string, shows: Shows, date1904: boolean): Value {
  const trimmed = raw.trim();
  if (trimmed.length > MAX_NUMBER_CHARS || !NUMBER.test(trimmed)) return { text: raw, kind: CELL_KINDS.text };
  const value = new Decimal(trimmed).toSignificantDigits(15);
  const date = shows === null ? null : dateOf(value, shows, date1904);
  return date ?? { text: value.isZero() ? "0" : value.toFixed(), kind: CELL_KINDS.number };
}

const ISO = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?Z?)?$|^(\d{2}:\d{2}:\d{2})(?:\.\d+)?$/;

export function isDay(iso: string): boolean {
  const day = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(iso);
}

/** A `t="d"` cell: an ISO date or time. */
export function isoValue(raw: string): Value {
  const found = ISO.exec(raw.trim());
  if (!found) return { text: raw, kind: CELL_KINDS.text };
  const [, date, clock, alone] = found;
  // «2026-02-31» is no day of the calendar.
  if (date && !isDay(date)) return { text: raw, kind: CELL_KINDS.text };
  if (alone) return { text: alone, kind: CELL_KINDS.time };
  const time = clock?.padEnd(8, ":00");
  return { text: time && time !== "00:00:00" ? `${date} ${time}` : date!, kind: CELL_KINDS.date };
}

/** NUL and a half of a surrogate pair are no characters: a database refuses them. */
export const storable = (text: string): string => text.replace(/[\0\p{Surrogate}]/gu, "\uFFFD");

/** `_x000D_` and the like: characters XML cannot hold, as Excel writes them in strings. */
export const unescaped = (text: string): string =>
  text.includes("_x")
    ? text.replace(/_x([0-9a-fA-F]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    : text;
