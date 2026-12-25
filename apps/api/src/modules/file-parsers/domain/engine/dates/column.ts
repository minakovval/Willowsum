// The dates of a table (ENG-04): one order of day, month and year per column, decided once with its proof or left open
// for one question. A wrong day must never be silent: in doubt a cell is unreadable or the field open. Neither the order
// of rows nor a balance proves anything here, so nothing takes one. Today comes in as the upload date.
import { DomainError } from "@willowsum/domain-kernel";

import { BUDDHIST_YEARS, buddhistYear, type CalendarName } from "../../calendars.ts";
import type { DateColumn } from "../direction/chain.ts";
import { makeRule, type Because, type Rule } from "../facts/rule.ts";
import type { CellReading, TableLayout } from "../layout.ts";
import { isNoValue } from "../table/values.ts";
import { epochDay, exists, isoDate, monthDay } from "./calendar.ts";
import { DATE_ORDERS, parseDate, type Candidate, type DateOrder, type ParsedDate } from "./parse.ts";

/** The requirement's thresholds (marked ✱ there). */
const MAX_COLUMN_GAP_DAYS = 5;
const MIN_PROVING_DATES = 2;
const EARLIEST = "1970-01-01";
const UPLOAD_SLACK_DAYS = 1;
/** A later date than this is no planned payment, only a wrong date. */
const PLANNED_DAYS = 366;
/** A two-digit year without a period: the one in the hundred years that end this far after the upload. */
const SHORT_YEARS_AHEAD = 10;
/** A longer period is not one of a statement, and bounds the search of a missing year. */
const MAX_PERIOD_YEARS = 10;
/** Bounds the work of comparing date columns with each other. */
const MAX_COMPARED_COLUMNS = 8;

export type DateCalendar = "gregorian" | CalendarName;
/** «self»: every cell tells its own date, so no order is chosen. */
export type DateChoice = DateOrder | "self";
export type DateRole = "operation" | "posting" | "value";

export interface DatesInput {
  /** The date columns of one table, aligned record by record. A role only orders the variants of the main date. */
  readonly columns: readonly { readonly cells: readonly string[]; readonly role?: DateRole }[];
  /** ISO date of the upload: the only «today» there is. */
  readonly uploadedOn: string;
  /** The statement period as the file writes its two ends. */
  readonly period?: readonly [string, string];
  /** From the language or country of the file; only orders the variants. */
  readonly prefer?: DateOrder;
  /** The calendar of a stored rule; a new rule finds its own. */
  readonly calendar?: DateCalendar;
}

interface Period {
  readonly from: string;
  readonly to: string;
}

interface Context {
  readonly uploadedOn: string;
  readonly period: Period | null;
  readonly calendar: DateCalendar;
  /** The person's year for dates that have none and no period to tell it. */
  readonly year: number | null;
}

export interface DateColumnFacts {
  readonly rule: Rule<DateChoice>;
  readonly format: { readonly order: DateOrder | null; readonly calendar: DateCalendar };
  /** A person must look at the column whatever they answer (FR 7). */
  readonly review: boolean;
  readonly role: DateRole | null;
  /** The source texts (FR 4). File content: never for logs. */
  readonly cells: readonly string[];
  readonly context: Context;
}

export interface DateDecision {
  readonly columns: readonly DateColumnFacts[];
  /** Which column gives the date of the operation; null with fewer than two. The value is the column's position. */
  readonly primary: Rule<string> | null;
}

export class DatesError extends DomainError {
  constructor() {
    super("UPLOAD_DATE_INVALID", "The upload date is not an ISO date");
  }
}

/** One possible date of a cell. */
interface Reading {
  readonly order: DateOrder;
  /** Null while the year is open. */
  readonly date: string | null;
  /** Equal keys are the same date. */
  readonly key: string;
  /** The years an open date may have. */
  readonly years: readonly number[];
  readonly inPeriod: boolean;
}

interface Cell {
  readonly parsed: ParsedDate;
  readonly readings: readonly Reading[];
}

const inside = (date: string, period: Period | null): boolean =>
  period !== null && date >= period.from && date <= period.to;

const yearOf = (iso: string): number => Number(iso.slice(0, 4));

/** FR 5: the century of the period, or without one the latest that is not far past the upload. */
function fullShort(short: number, month: number, day: number, context: Context): number {
  const { period } = context;
  if (period === null) {
    const last = yearOf(context.uploadedOn) + SHORT_YEARS_AHEAD;
    return last - ((last - short) % 100);
  }
  const middle = (epochDay(period.from) + epochDay(period.to)) / 2;
  const century = Math.floor(yearOf(period.from) / 100) * 100;
  const distance = (year: number) => Math.abs(epochDay(isoDate(year, month, day)) - middle);
  return [century - 100, century, century + 100]
    .map((base) => base + short)
    .reduce((best, year) => (distance(year) < distance(best) ? year : best));
}

/** The Gregorian year of a written four-digit one under the column's calendar. */
function calendarYear(year: number, calendar: DateCalendar): number | null {
  const buddhist = year >= BUDDHIST_YEARS.first && year <= BUDDHIST_YEARS.last;
  if (calendar === "buddhist") return buddhist ? buddhistYear(year) : null;
  return buddhist ? null : year;
}

function resolve(candidate: Candidate, short: boolean, context: Context): Reading | null {
  const { order, month, day } = candidate;
  const dated = (year: number): Reading | null => {
    if (!exists(year, month, day)) return null;
    const date = isoDate(year, month, day);
    return { order, date, key: date, years: [], inPeriod: inside(date, context.period) };
  };
  if (candidate.year !== null) {
    if (short) {
      if (context.calendar === "buddhist") return null;
      return dated(fullShort(candidate.year, month, day, context));
    }
    const year = calendarYear(candidate.year, context.calendar);
    return year === null ? null : dated(year);
  }
  const { period } = context;
  const years: number[] = [];
  if (period !== null) {
    for (let year = yearOf(period.from); year <= yearOf(period.to); year++) {
      if (exists(year, month, day)) years.push(year);
    }
    // «29.02» where the period has no leap year is a date of no year.
    if (years.length === 0) return null;
  }
  const within = years.filter((year) => inside(isoDate(year, month, day), period));
  if (within.length === 1) return dated(within[0]!);
  // Two years fit, or none: nothing is guessed, the person's year decides.
  if (context.year !== null) return dated(context.year);
  return { order, date: null, key: monthDay(month, day), years, inPeriod: within.length > 0 };
}

function cellOf(text: string, context: Context): Cell | null {
  const parsed = parseDate(text);
  if (parsed === null) return null;
  const readings = parsed.candidates
    .map((candidate) => resolve(candidate, parsed.short, context))
    .filter((reading) => reading !== null);
  return { parsed, readings };
}

const same = (cell: Cell): boolean => cell.readings.every((r) => r.key === cell.readings[0]!.key);
const choice = (cell: Cell | null): cell is Cell =>
  !!cell && cell.parsed.own === null && cell.readings.length > 0;
/** The column has to choose for this cell: two dates, or a single one that was not enough to prove the order. */
const doubtful = (cell: Cell): boolean => cell.readings.length === 1 || !same(cell);

/** FR 1: a value with one possible order. With two digits of a year, a date no statement can hold is a typing error. */
function provesAlone(cell: Cell, context: Context): boolean {
  if (cell.readings.length !== 1) return false;
  if (!cell.parsed.short) return true;
  const { date } = cell.readings[0]!;
  return (
    date !== null && date >= EARLIEST && epochDay(date) <= epochDay(context.uploadedOn) + UPLOAD_SLACK_DAYS
  );
}

/**
 * The order that the period or another column proves: at least two dates fit in it alone, and none fits only in another.
 * A date that is the same under every order says nothing.
 */
function outsideProof(
  cells: readonly (Cell | null)[],
  fits: (reading: Reading, row: number) => boolean,
): DateOrder | null {
  let common: readonly DateOrder[] = DATE_ORDERS;
  let votes = 0;
  cells.forEach((cell, row) => {
    if (!choice(cell) || same(cell)) return;
    const fitting = cell.readings.filter((reading) => fits(reading, row));
    if (fitting.length === 0 || fitting.some((r) => r.key !== fitting[0]!.key)) return;
    votes++;
    common = common.filter((order) => fitting.some((r) => r.order === order));
  });
  return votes >= MIN_PROVING_DATES && common.length === 1 ? common[0]! : null;
}

function proofsOf(
  cells: readonly (Cell | null)[],
  context: Context,
  witnesses: readonly (readonly (string | null)[])[],
): Map<DateOrder, Because> {
  const proofs = new Map<DateOrder, Because>();
  const prove = (order: DateOrder | null, because: Because) => {
    if (order && !proofs.has(order)) proofs.set(order, because);
  };
  for (const cell of cells) {
    if (choice(cell) && provesAlone(cell, context)) prove(cell.readings[0]!.order, "one-reading");
  }
  if (context.period)
    prove(
      outsideProof(cells, (r) => r.inPeriod),
      "statement-period",
    );
  for (const dates of witnesses) {
    const near = (reading: Reading, row: number) => {
      const other = dates[row];
      return (
        !!other && !!reading.date && Math.abs(epochDay(reading.date) - epochDay(other)) <= MAX_COLUMN_GAP_DAYS
      );
    };
    prove(outsideProof(cells, near), "second-date-column");
  }
  return proofs;
}

/** The orders that could be answered: those that read every cell, one of each that give the same dates. */
function liveOrders(cells: readonly (Cell | null)[], prefer: DateOrder | undefined): DateOrder[] {
  const chosen = cells.filter(choice);
  const orders: DateOrder[] = prefer
    ? [prefer, ...DATE_ORDERS.filter((o) => o !== prefer)]
    : [...DATE_ORDERS];
  const reads = (order: DateOrder) => (cell: Cell) => cell.readings.some((r) => r.order === order);
  const some = orders.filter((order) => chosen.some(reads(order)));
  const every = some.filter((order) => chosen.every(reads(order)));
  const seen = new Set<string>();
  return (every.length > 0 ? every : some).filter((order) => {
    const dates = chosen.map((cell) => cell.readings.find((r) => r.order === order)?.key ?? "").join();
    if (seen.has(dates)) return false;
    seen.add(dates);
    return true;
  });
}

function ruleOf(
  cells: readonly (Cell | null)[],
  proofs: Map<DateOrder, Because>,
  prefer: DateOrder | undefined,
): Rule<DateChoice> {
  const open = (because: Because, alive: readonly DateOrder[]) =>
    makeRule<DateChoice>({ field: "date", value: null, basis: "open", because, alive });
  if (proofs.size > 1) return open("conflicting-notation", [...proofs.keys()]);
  if (proofs.size === 1) {
    const [order, because] = [...proofs][0]!;
    return makeRule<DateChoice>({ field: "date", value: order, basis: "proof", because });
  }
  if (cells.some((cell) => choice(cell) && doubtful(cell)))
    return open("no-proof", liveOrders(cells, prefer));
  const dated = cells.filter((cell): cell is Cell => !!cell && cell.readings.length > 0);
  const all = (own: ParsedDate["own"]) => dated.length > 0 && dated.every((cell) => cell.parsed.own === own);
  return makeRule<DateChoice>({
    field: "date",
    value: all("year-first") ? "ymd" : "self",
    basis: "proof",
    because: all("year-first") ? "year-first" : all("month-name") ? "month-name" : "same-both-ways",
  });
}

function facts(
  rule: Rule<DateChoice>,
  cells: readonly string[],
  role: DateRole | null,
  context: Context,
): DateColumnFacts {
  const order = rule.value === "self" ? null : rule.value;
  return Object.freeze({
    rule,
    format: Object.freeze({ order, calendar: context.calendar }),
    review: rule.because === "conflicting-notation",
    role,
    cells: Object.freeze([...cells]),
    context: Object.freeze(context),
  });
}

/** FR 8: what the reader already knows keeps its calendar, everything else is Gregorian. */
function calendarOf(cells: readonly string[]): DateCalendar {
  let buddhist = 0;
  let japanese = 0;
  let dated = 0;
  for (const text of cells) {
    const parsed = parseDate(text);
    const year = parsed?.candidates[0]?.year;
    if (parsed === null || year === undefined) continue;
    dated++;
    if (parsed.era) japanese++;
    if (year !== null && year >= BUDDHIST_YEARS.first && year <= BUDDHIST_YEARS.last) buddhist++;
  }
  if (dated > 0 && japanese === dated) return "japanese";
  return dated > 0 && buddhist === dated ? "buddhist" : "gregorian";
}

/** A period is written unambiguously when every way to read its two ends gives the same two dates. */
function periodOf(input: DatesInput): Period | null {
  if (!input.period) return null;
  const context: Context = {
    uploadedOn: input.uploadedOn,
    period: null,
    calendar: input.calendar ?? calendarOf(input.period),
    year: null,
  };
  const [from, to] = input.period.map((text) => cellOf(text, context));
  if (!from || !to) return null;
  const found = new Map<string, Period>();
  for (const a of from.readings) {
    for (const b of to.readings) {
      // Both ends are written in one way; an end that tells its own date binds nothing.
      if (from.parsed.own === null && to.parsed.own === null && a.order !== b.order) continue;
      if (a.date && b.date) found.set(a.date + b.date, { from: a.date, to: b.date });
    }
  }
  const [period] = found.values();
  if (found.size !== 1 || !period || period.from > period.to) return null;
  return yearOf(period.to) - yearOf(period.from) <= MAX_PERIOD_YEARS ? Object.freeze(period) : null;
}

export function decideDates(input: DatesInput): DateDecision {
  const today = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.uploadedOn);
  const [year, month, day] = (today ?? []).slice(1).map(Number);
  if (!today || month! < 1 || month! > 12 || !exists(year!, month!, day!)) throw new DatesError();
  const period = periodOf(input);
  const read = input.columns.map(({ cells }) => {
    const context: Context = {
      uploadedOn: input.uploadedOn,
      period,
      calendar: input.calendar ?? calendarOf(cells),
      year: null,
    };
    return { context, cells: cells.map((text) => cellOf(text, context)) };
  });
  // A column that proves another one is read by its own writing only.
  const own = read.slice(0, MAX_COMPARED_COLUMNS).map(({ context, cells }) => {
    const rule = ruleOf(cells, proofsOf(cells, { ...context, period: null }, []), input.prefer);
    if (rule.basis !== "proof") return null;
    return cells.map((cell) => (cell ? (pick(cell, rule)?.date ?? null) : null));
  });
  const columns = read.map(({ context, cells }, i) => {
    const witnesses = own.filter((dates) => dates !== null);
    const rule = ruleOf(cells, proofsOf(cells, context, witnesses), input.prefer);
    return facts(rule, input.columns[i]!.cells, input.columns[i]!.role ?? null, context);
  });
  return decision(columns, null);
}

/** The reading of a cell under the column's decision; none where the decision does not read it. */
function pick(cell: Cell, rule: Rule<DateChoice>): Reading | null {
  const first = cell.readings[0] ?? null;
  if (cell.parsed.own !== null) return first;
  // FR 7: only what can be read in one way is read, and marked.
  if (rule.because === "conflicting-notation") return same(cell) ? first : null;
  if (rule.value === null || rule.value === "self") return doubtful(cell) ? null : first;
  return cell.readings.find((r) => r.order === rule.value) ?? null;
}

export type DateMark =
  "outside-period" | "before-1970" | "after-upload" | "not-yet-posted" | "year-open" | "conflicting-orders";

export interface MarkedDate {
  readonly reading: CellReading<string>;
  readonly marks: readonly DateMark[];
}

/** FR 3. */
function rangeMarks(date: string, { period, uploadedOn }: Context): DateMark[] {
  const marks: DateMark[] = [];
  if (period && !inside(date, period)) marks.push("outside-period");
  if (date < EARLIEST) marks.push("before-1970");
  const ahead = epochDay(date) - epochDay(uploadedOn);
  if (ahead > UPLOAD_SLACK_DAYS) {
    marks.push("after-upload");
    if (ahead <= PLANNED_DAYS) marks.push("not-yet-posted");
  }
  return marks;
}

/** One cell under the column's decision. A cell that contradicts it is unreadable, never read in another order. */
export function readDateCell(column: DateColumnFacts, text: string): MarkedDate {
  if (isNoValue(text)) return { reading: { kind: "empty" }, marks: [] };
  const cell = cellOf(text, column.context);
  const reading = cell && pick(cell, column.rule);
  if (!reading?.date) {
    return { reading: { kind: "unreadable" }, marks: reading ? ["year-open"] : [] };
  }
  const marks = rangeMarks(reading.date, column.context);
  if (column.review) marks.push("conflicting-orders");
  return { reading: { kind: "value", value: reading.date }, marks };
}

/** The reader of `TableLayout.readDate`. */
export const dateReader =
  (column: DateColumnFacts): TableLayout["readDate"] =>
  (text) =>
    readDateCell(column, text).reading;

const valueAt = (column: DateColumnFacts, row: number): string | null => {
  const { reading } = readDateCell(column, column.cells[row] ?? "");
  return reading.kind === "value" ? reading.value : null;
};

/**
 * What the dates say about the order of the rows (ENG-06 FR 3): every reading still possible. Nothing where the column
 * contradicts itself or a year is open, for then the rows that remain could run another way.
 */
export function dateReadings(column: DateColumnFacts): DateColumn {
  if (column.review) return [];
  const { rule, context } = column;
  const rules =
    rule.basis !== "open"
      ? [rule]
      : (rule.alive as readonly DateOrder[]).map((value): Rule<DateChoice> => ({
          ...rule,
          value,
          because: "person-answer",
        }));
  const cells = column.cells.map((text) => (isNoValue(text) ? null : cellOf(text, context)));
  const readings: (string | null)[][] = [];
  for (const assumed of rules) {
    const picked = cells.map((cell) => (cell ? pick(cell, assumed) : null));
    if (picked.some((reading) => reading !== null && reading.date === null)) return [];
    readings.push(picked.map((reading) => reading?.date ?? null));
  }
  return readings;
}

/** FR 4: the columns are the same when no row differs in them. */
function sameColumns(columns: readonly DateColumnFacts[]): boolean {
  const [first, ...others] = columns as [DateColumnFacts, ...DateColumnFacts[]];
  const rows = Math.max(...columns.map((column) => column.cells.length));
  for (let row = 0; row < rows; row++) {
    const text = (first.cells[row] ?? "").trim();
    const value = valueAt(first, row);
    for (const other of others) {
      const otherValue = valueAt(other, row);
      if (value !== null && otherValue !== null) {
        if (value !== otherValue) return false;
      } else if (text !== (other.cells[row] ?? "").trim()) return false;
    }
  }
  return true;
}

const ROLE_RANK: Readonly<Record<DateRole, number>> = { operation: 0, posting: 1, value: 2 };

function primaryOf(columns: readonly DateColumnFacts[]): Rule<string> | null {
  if (columns.length < 2) return null;
  if (sameColumns(columns)) {
    return makeRule({ field: "primary-date", value: "0", basis: "proof", because: "same-in-all-rows" });
  }
  const rank = (i: number) => (columns[i]!.role ? ROLE_RANK[columns[i]!.role!] : 3);
  const alive = [...columns.keys()].sort((a, b) => rank(a) - rank(b)).map(String);
  return makeRule({ field: "primary-date", value: null, basis: "open", because: "no-proof", alive });
}

/** A main date the person chose stays; anything else follows the columns. */
function decision(columns: readonly DateColumnFacts[], primary: Rule<string> | null): DateDecision {
  return Object.freeze({
    columns: Object.freeze([...columns]),
    primary: primary?.basis === "person" ? primary : primaryOf(columns),
  });
}

export interface DateExample {
  readonly column: number;
  readonly row: number;
  /** File content: never for logs. */
  readonly text: string;
  /** One per variant: an ISO date, «--MM-DD» while the year is open, null where the variant does not read it. */
  readonly dates: readonly (string | null)[];
}

export interface DateQuestion {
  readonly columns: readonly number[];
  readonly variants: readonly DateOrder[];
  readonly examples: readonly DateExample[];
}

const isAsked = ({ rule }: DateColumnFacts): boolean => rule.basis === "open" && rule.because === "no-proof";

const spread = (example: DateExample): number => new Set(example.dates).size;

/** Keeps the two examples of different texts that the variants tell apart the most, the better first. */
function keep(found: DateExample[], example: DateExample): void {
  const [best, second] = found;
  if (!best || spread(example) > spread(best)) found.splice(0, found.length, example, ...found.slice(0, 1));
  else if (example.text !== best.text && (!second || spread(example) > spread(second))) found[1] = example;
}

/** FR 2: one question for the file, with at most two rows: those that the variants tell apart the most. */
export function dateQuestion({ columns }: DateDecision): DateQuestion | null {
  const asked = [...columns.keys()].filter((i) => isAsked(columns[i]!));
  if (asked.length === 0) return null;
  const variants = [...new Set(asked.flatMap((i) => columns[i]!.rule.alive as readonly DateOrder[]))];
  const found: DateExample[] = [];
  for (const column of asked) {
    const { cells, context } = columns[column]!;
    cells.forEach((text, row) => {
      const cell = cellOf(text, context);
      if (!choice(cell) || !doubtful(cell)) return;
      const dates = variants.map((order) => cell.readings.find((r) => r.order === order)?.key ?? null);
      keep(found, { column, row, text, dates });
    });
  }
  return { columns: asked, variants, examples: found };
}

/** The person's order goes to the open columns that allow it; it never overrides a proof. */
export function answerDateOrder(input: DateDecision, order: DateOrder): DateDecision {
  const because = "person-answer" as const;
  const columns = input.columns.map((column) => {
    const alive = column.rule.alive as readonly DateChoice[];
    if (!isAsked(column) || !alive.includes(order)) return column;
    const rejected = alive.filter((v) => v !== order).map((value) => ({ value, because }));
    const rule = makeRule<DateChoice>({ field: "date", value: order, basis: "person", because, rejected });
    return facts(rule, column.cells, column.role, column.context);
  });
  return decision(columns, input.primary);
}

export interface YearQuestion {
  readonly columns: readonly number[];
  /** Up to two rows whose year the file does not tell, with the years the period leaves. */
  readonly examples: readonly (Omit<DateExample, "dates"> & {
    readonly date: string;
    readonly years: readonly number[];
  })[];
}

/** FR 5: asked when a date has two possible years, or none to take. */
export function yearQuestion({ columns }: DateDecision): YearQuestion | null {
  const asked = new Set<number>();
  const examples: YearQuestion["examples"][number][] = [];
  columns.forEach(({ cells, context, rule }, column) => {
    cells.forEach((text, row) => {
      const cell = cellOf(text, context);
      const reading = cell && pick(cell, rule);
      if (!reading || reading.date !== null) return;
      asked.add(column);
      if (examples.length < 2) examples.push({ column, row, text, date: reading.key, years: reading.years });
    });
  });
  return asked.size === 0 ? null : { columns: [...asked], examples };
}

/** The year of the dates the file gives none; a year the period tells stays. */
export function answerYear(input: DateDecision, year: number): DateDecision {
  if (!Number.isInteger(year) || year < 1970 || year > 9999) return input;
  const columns = input.columns.map((column) =>
    facts(column.rule, column.cells, column.role, { ...column.context, year }),
  );
  return decision(columns, input.primary);
}

/** The person's choice of the main date column. */
export function answerPrimaryDate(input: DateDecision, column: number): DateDecision {
  const primary = input.primary;
  if (primary?.basis !== "open" || !primary.alive.includes(String(column))) return input;
  const because = "person-answer" as const;
  const rejected = primary.alive.filter((v) => v !== String(column)).map((value) => ({ value, because }));
  const rule = makeRule({ field: "primary-date", value: String(column), basis: "person", because, rejected });
  return decision(input.columns, rule);
}

export interface OperationDate {
  readonly column: number;
  readonly role: DateRole | null;
  readonly text: string;
  readonly date: string | null;
}

/** FR 4: every date of a record, each with its source text. */
export const operationDates = ({ columns }: DateDecision, row: number): readonly OperationDate[] =>
  columns.map((column, i) => ({
    column: i,
    role: column.role,
    text: column.cells[row] ?? "",
    date: valueAt(column, row),
  }));
