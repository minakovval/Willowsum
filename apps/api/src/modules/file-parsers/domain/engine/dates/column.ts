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
/** A latest date further back than this may ask whether the year is right: another calendar runs 7 or 8 behind. */
const OLD_AFTER_YEARS = 6;
/**
 * A year of four digits from 1970 on is asked only where the latest date is more than the first and at most the second
 * number of years before the upload: a fresh statement of a calendar 7 years 8 months behind lands there.
 */
const FULL_YEAR_ASKED_AFTER = 7;
const FULL_YEAR_ASKED_UP_TO = 9;
/** A longer period is not one of a statement, and bounds the search of a missing year. */
const MAX_PERIOD_YEARS = 10;
/** Dates without a year: two rows further apart than a quarter do not tell which of them is the earlier. */
const MAX_YEAR_STEP_DAYS = 92;
const HALF_YEAR_DAYS = 183;
/** So many steps the same way tell which way the rows run. */
const MIN_ORDER_STEPS = 2;
/** The circle of month and day, 29 February counted. */
const YEAR_DAYS = 366;
/** Years offered for dates without one, and how far back a year is looked for («29.02»). */
const OFFERED_YEARS = 2;
const OFFERED_BACK = 8;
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

const NONE_EARLIER: ReadonlySet<string> = new Set();

interface Context {
  readonly uploadedOn: string;
  readonly period: Period | null;
  readonly calendar: DateCalendar;
  /** The person's year for dates that have none and no period to tell it: the year of the latest such date. */
  readonly year: number | null;
  /** «--MM-DD» of the dates that stand in the year before that one (the statement crosses New Year). */
  readonly earlier: ReadonlySet<string>;
  /** The rows do not tell which dates stand in the year before: all took the person's year and are to be checked. */
  readonly yearUnsure: boolean;
  /** The calendar was taken from the digits of the years, not from a stored rule. */
  readonly inferredBuddhist: boolean;
  /** Every yearless date of the column may as well be a month and a year of the period: none takes its year from it. */
  readonly monthYear: boolean;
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
  /** The year is the person's answer, one for the whole file: another row may need another year. */
  readonly answered: boolean;
}

interface Cell {
  readonly parsed: ParsedDate;
  readonly readings: readonly Reading[];
  /** May be a month and a year: it proves no order. */
  readonly monthYear: boolean;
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

/** Calendars of stored rules whose numbers are no Gregorian dates and that this engine does not read. */
const UNREAD_CALENDARS: ReadonlySet<DateCalendar> = new Set(["hijri", "jalali", "minguo"]);

function resolve(candidate: Candidate, short: boolean, context: Context, monthYear: boolean): Reading | null {
  if (UNREAD_CALENDARS.has(context.calendar)) return null;
  const { order, month, day } = candidate;
  const dated = (year: number, answered = false): Reading | null => {
    if (!exists(year, month, day)) return null;
    const date = isoDate(year, month, day);
    return { order, date, key: date, years: [], inPeriod: inside(date, context.period), answered };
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
  // A date that may be a month and a year («Mar-26») takes nothing from the period and casts no vote in it.
  const within = monthYear ? [] : years.filter((year) => inside(isoDate(year, month, day), period));
  if (within.length === 1) return dated(within[0]!);
  // Two years fit, or none: nothing is guessed, the person's year decides.
  if (context.year !== null) {
    return dated(context.year - (context.earlier.has(monthDay(month, day)) ? 1 : 0), true);
  }
  return {
    order,
    date: null,
    key: monthDay(month, day),
    years,
    inPeriod: within.length > 0,
    answered: false,
  };
}

function cellOf(text: string, context: Context): Cell | null {
  const parsed = parseDate(text);
  if (parsed === null) return null;
  const readings = parsed.candidates
    .map((candidate) =>
      resolve(candidate, parsed.short, context, context.monthYear && parsed.trailing !== null),
    )
    .filter((reading) => reading !== null);
  return { parsed, readings, monthYear: context.monthYear && parsed.trailing !== null };
}

const same = (cell: Cell): boolean => cell.readings.every((r) => r.key === cell.readings[0]!.key);
const choice = (cell: Cell | null): cell is Cell =>
  !!cell && cell.parsed.own === null && cell.readings.length > 0;
/** The column has to choose for this cell: two dates, or a single one that was not enough to prove the order. */
const doubtful = (cell: Cell): boolean => cell.readings.length === 1 || !same(cell);

/** With two digits of a year, a cell that only gives dates no statement can hold is a typing error. */
const plausible = (cell: Cell, context: Context): boolean =>
  !cell.parsed.short ||
  cell.readings.some(
    ({ date }) =>
      date !== null && date >= EARLIEST && epochDay(date) <= epochDay(context.uploadedOn) + UPLOAD_SLACK_DAYS,
  );

/** FR 1: a value with one possible order. */
const provesAlone = (cell: Cell, context: Context): boolean =>
  !cell.monthYear && cell.readings.length === 1 && plausible(cell, context);

/**
 * The order that the period or another column proves: at least two dates fit in it alone, and none fits only in another.
 * A date that is the same under every order says nothing.
 */
function outsideProof(
  cells: readonly (Cell | null)[],
  context: Context,
  fits: (reading: Reading, row: number) => boolean,
): DateOrder | null {
  let common: readonly DateOrder[] = DATE_ORDERS;
  const votes = new Map<DateOrder, Set<string>>();
  cells.forEach((cell, row) => {
    // A cell that proves an order alone is a proof beside this one, and a contradiction of the two is FR 7's to tell.
    if (!choice(cell) || provesAlone(cell, context) || (cell.readings.length > 1 && same(cell))) return;
    const fitting = cell.readings.filter((reading) => fits(reading, row));
    if (fitting.length === 0) return;
    // Only a date that fits in one order alone is a vote; one that fits in two still speaks against the others.
    if (fitting.length === 1) {
      const { order, key } = fitting[0]!;
      votes.set(order, (votes.get(order) ?? new Set()).add(key));
    }
    common = common.filter((order) => fitting.some((r) => r.order === order));
  });
  return common.find((order) => (votes.get(order)?.size ?? 0) >= MIN_PROVING_DATES) ?? null;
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
      outsideProof(cells, context, (r) => r.inPeriod),
      "statement-period",
    );
  for (const dates of witnesses) {
    const near = (reading: Reading, row: number) => {
      const other = dates[row];
      return (
        !!other && !!reading.date && Math.abs(epochDay(reading.date) - epochDay(other)) <= MAX_COLUMN_GAP_DAYS
      );
    };
    prove(outsideProof(cells, context, near), "second-date-column");
  }
  return proofs;
}

/**
 * The orders that could be answered: those that read every cell, one of each that give the same dates. A cell that is
 * itself a typing error («31/04/26») excludes no order: the true one would be missing from the question.
 */
function liveOrders(
  cells: readonly (Cell | null)[],
  prefer: DateOrder | undefined,
  context: Context,
): DateOrder[] {
  const chosen = cells.filter(choice);
  const orders: DateOrder[] = prefer
    ? [prefer, ...DATE_ORDERS.filter((o) => o !== prefer)]
    : [...DATE_ORDERS];
  const reads = (order: DateOrder) => (cell: Cell) => cell.readings.some((r) => r.order === order);
  const some = orders.filter((order) => chosen.some(reads(order)));
  const telling = chosen.filter((cell) => plausible(cell, context));
  const every = some.filter((order) => telling.every(reads(order)));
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
  context: Context,
): Rule<DateChoice> {
  const open = (because: Because, alive: readonly DateOrder[]) =>
    makeRule<DateChoice>({ field: "date", value: null, basis: "open", because, alive });
  if (proofs.size > 1) return open("conflicting-notation", [...proofs.keys()]);
  if (proofs.size === 1) {
    const [order, because] = [...proofs][0]!;
    return makeRule<DateChoice>({ field: "date", value: order, basis: "proof", because });
  }
  if (cells.some((cell) => choice(cell) && doubtful(cell)))
    return open("no-proof", liveOrders(cells, prefer, context));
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

/**
 * «Mar-26» in every yearless row of a statement of 2026 may be March 2026, not the 26th of March: the person is asked.
 */
function monthAndYear(cells: readonly string[], period: Period | null): boolean {
  if (period === null) return false;
  const years = new Set<number>();
  for (let year = yearOf(period.from); year <= yearOf(period.to); year++) years.add(year % 100);
  const trailing = cells.map((text) => parseDate(text)?.trailing ?? null).filter((n) => n !== null);
  return trailing.length > 0 && trailing.every((n) => years.has(n));
}

/** The statement period as the two dates the file writes; null where it does not read in one way (ENG-04 FR 5). */
export const statementPeriod = (
  period: readonly [string, string],
  uploadedOn: string,
): { readonly from: string; readonly to: string } | null => periodOf({ columns: [], uploadedOn, period });

/** A period is written unambiguously when every way to read its two ends gives the same two dates. */
function periodOf(input: DatesInput): Period | null {
  if (!input.period) return null;
  const context: Context = {
    uploadedOn: input.uploadedOn,
    period: null,
    calendar: input.calendar ?? calendarOf(input.period),
    year: null,
    earlier: NONE_EARLIER,
    yearUnsure: false,
    inferredBuddhist: false,
    monthYear: false,
  };
  const [from, to] = input.period.map((text) => cellOf(text, context));
  // A month that may be another one gives no period: it would prove orders and years.
  if (!from || !to || from.parsed.doubtfulMonth || to.parsed.doubtfulMonth) return null;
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
    const calendar = input.calendar ?? calendarOf(cells);
    const context: Context = {
      uploadedOn: input.uploadedOn,
      period,
      calendar,
      year: null,
      earlier: NONE_EARLIER,
      yearUnsure: false,
      inferredBuddhist: input.calendar === undefined && calendar === "buddhist",
      monthYear: monthAndYear(cells, period),
    };
    return { context, cells: cells.map((text) => cellOf(text, context)) };
  });
  // A column that proves another one is read by its own writing only.
  const own = read.slice(0, MAX_COMPARED_COLUMNS).map(({ context, cells }) => {
    const rule = ruleOf(cells, proofsOf(cells, { ...context, period: null }, []), input.prefer, context);
    if (rule.basis !== "proof") return null;
    return cells.map((cell) =>
      cell && !cell.parsed.doubtfulMonth ? (pick(cell, rule)?.date ?? null) : null,
    );
  });
  const columns = read.map(({ context, cells }, i) => {
    const witnesses = own.filter((dates) => dates !== null);
    const rule = ruleOf(cells, proofsOf(cells, context, witnesses), input.prefer, context);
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
  | "outside-period"
  | "before-1970"
  | "after-upload"
  | "not-yet-posted"
  | "year-open"
  | "year-answered"
  | "year-doubtful"
  | "month-doubtful"
  | "year-place-doubtful"
  | "calendar-inferred"
  | "conflicting-orders";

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

/** «26-Mar-03»: the first number as the year gives a date the statement could hold, and a likelier one. */
function couldBeTurned(front: Candidate | null, date: string, { uploadedOn }: Context): boolean {
  if (front === null) return false;
  const turned = isoDate(2000 + front.year!, front.month, front.day);
  const last = epochDay(uploadedOn) + UPLOAD_SLACK_DAYS;
  return epochDay(turned) <= last && (turned > date || epochDay(date) > last);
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
  if (reading.answered) {
    marks.push("year-answered");
    if (column.context.yearUnsure) marks.push("year-doubtful");
  }
  const { doubtfulMonth, yearInFront } = cell!.parsed;
  if (doubtfulMonth) marks.push("month-doubtful");
  if (couldBeTurned(yearInFront, reading.date, column.context)) {
    marks.push("year-place-doubtful");
  }
  if (column.context.inferredBuddhist) marks.push("calendar-inferred");
  if (column.review) marks.push("conflicting-orders");
  return { reading: { kind: "value", value: reading.date }, marks };
}

/**
 * The marks an operation carries. Not the two about a year the person gives: they gave it themselves, and a cell
 * without a year is no date of an operation.
 */
export type OperationDateMark = Exclude<DateMark, "year-open" | "year-answered">;

/** The marks of the date of one cell; none where the column gives it no date. */
export function operationDateMarks(column: DateColumnFacts, text: string): readonly OperationDateMark[] {
  return readDateCell(column, text).marks.filter(
    (mark): mark is OperationDateMark => mark !== "year-open" && mark !== "year-answered",
  );
}

export interface LatestDate {
  readonly row: number;
  readonly date: string;
}

/** The cell writes its year with four digits: not two, not an era's number, not none. */
function yearInFull(text: string): boolean {
  const parsed = parseDate(text);
  return !!parsed && !parsed.short && !parsed.era && parsed.candidates[0]?.year != null;
}

/**
 * The latest date of these rows where its year is to be asked: nothing is converted, the person says whether the year is
 * right. A year of four digits from 1970 on is asked only when the date is more than 7 and at most 9 years before the
 * upload, any other writing when it is more than 6 years before; of one date written both ways the other writing speaks.
 * Dates after the upload are marked already and do not vouch for the others. A year the person gave is not asked again,
 * and does not vouch for the years the file prints. Where no date of these rows vouches, the dates of `others` do.
 */
export function oldLatestDate(
  column: DateColumnFacts,
  rows: readonly number[],
  others: readonly number[] = [],
): LatestDate | null {
  const { uploadedOn } = column.context;
  let latest: (LatestDate & { readonly full: boolean }) | null = null;
  for (const row of rows) {
    const text = column.cells[row] ?? "";
    const { reading, marks } = readDateCell(column, text);
    if (reading.kind !== "value" || marks.includes("after-upload") || marks.includes("year-answered"))
      continue;
    const date = reading.value;
    if (latest && date < latest.date) continue;
    const full = yearInFull(text);
    if (!latest || date > latest.date || (latest.full && !full)) latest = { row, date, full };
  }
  if (!latest && others.length > 0) return oldLatestDate(column, others);
  if (!latest) return null;
  // ISO texts compare as dates; a date exactly that many years back is not yet further back.
  const yearsBack = (years: number) => `${yearOf(uploadedOn) - years}${uploadedOn.slice(4)}`;
  const asked =
    latest.full && latest.date >= EARLIEST
      ? latest.date < yearsBack(FULL_YEAR_ASKED_AFTER) && latest.date >= yearsBack(FULL_YEAR_ASKED_UP_TO)
      : latest.date < yearsBack(OLD_AFTER_YEARS);
  return asked ? { row: latest.row, date: latest.date } : null;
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
 * contradicts itself or a year is open, for then the rows that remain could run another way. Nor where a year is the
 * person's one answer or may stand in front: December before January would run backwards and turn every amount's sign.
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
  // A doubted month could turn the order of the rows.
  if (cells.some((cell) => cell?.parsed.doubtfulMonth)) return [];
  const readings: (string | null)[][] = [];
  for (const assumed of rules) {
    const picked = cells.map((cell) => (cell ? pick(cell, assumed) : null));
    const unsure = picked.some(
      (reading, row) =>
        reading !== null &&
        (reading.date === null ||
          reading.answered ||
          couldBeTurned(cells[row]!.parsed.yearInFront, reading.date, context)),
    );
    if (unsure) return [];
    readings.push(picked.map((reading) => reading?.date ?? null));
  }
  return readings;
}

/** FR 4: the columns are the same when no row differs in them. */
function sameColumns(columns: readonly DateColumnFacts[]): boolean {
  const [first, ...others] = columns as [DateColumnFacts, ...DateColumnFacts[]];
  const rows = columns.reduce((most, column) => Math.max(most, column.cells.length), 0);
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

/**
 * FR 2: one question for the file, with the rows that the variants tell apart the most: two of the only open column, or
 * one of each when there are several, so that the answer goes to no column the person has not seen.
 */
export function dateQuestion({ columns }: DateDecision): DateQuestion | null {
  const asked = [...columns.keys()].filter((i) => isAsked(columns[i]!));
  if (asked.length === 0) return null;
  const variants = [...new Set(asked.flatMap((i) => columns[i]!.rule.alive as readonly DateOrder[]))];
  const examples: DateExample[] = [];
  for (const column of asked) {
    const found: DateExample[] = [];
    const { cells, context } = columns[column]!;
    cells.forEach((text, row) => {
      const cell = cellOf(text, context);
      if (!choice(cell) || !doubtful(cell)) return;
      const dates = variants.map((order) => cell.readings.find((r) => r.order === order)?.key ?? null);
      keep(found, { column, row, text, dates });
    });
    examples.push(...found.slice(0, asked.length === 1 ? 2 : 1));
  }
  return { columns: asked, variants, examples };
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

/** A row of a date written without a year, in the order of the rows. */
interface YearlessRow {
  readonly row: number;
  readonly key: string;
  /** Its year is the person's to give. */
  readonly asked: boolean;
  /** The years the period leaves for it. */
  readonly years: readonly number[];
}

function yearlessRows({ cells, context, rule }: DateColumnFacts): YearlessRow[] {
  const open = { ...context, year: null, earlier: NONE_EARLIER, yearUnsure: false };
  return cells.flatMap((text, row) => {
    const cell = isNoValue(text) ? null : cellOf(text, open);
    if (!cell || cell.parsed.candidates.some(({ year }) => year !== null)) return [];
    const reading = pick(cell, rule);
    if (!reading) return [];
    const key = reading.date === null ? reading.key : `-${reading.date.slice(4)}`;
    return [{ row, key, asked: reading.date === null, years: reading.years }];
  });
}

/** The day of a leap year, from 0: where «--MM-DD» stands on the circle of a year. */
const dayOfYear = (key: string): number => epochDay(`2000${key.slice(1)}`) - epochDay("2000-01-01");

/**
 * Which asked dates stand a year before the latest of them. Each row is taken as the nearest day to the row above, in
 * either direction, so newest first and a late posting read the same. A step longer than a quarter, or rows that run
 * over a whole year, do not tell it: nothing steps back and the dates are marked.
 */
function yearSteps(rows: readonly YearlessRow[]): Pick<Context, "earlier" | "yearUnsure"> {
  const places: number[] = [];
  let unsure = false;
  let [day, place, first, last] = [0, 0, Infinity, -Infinity];
  rows.forEach(({ key }, i) => {
    const next = dayOfYear(key);
    const ahead = (next - day + YEAR_DAYS) % YEAR_DAYS;
    const step = ahead > HALF_YEAR_DAYS ? ahead - YEAR_DAYS : ahead;
    if (i > 0 && Math.abs(step) > MAX_YEAR_STEP_DAYS) unsure = true;
    place = i === 0 ? next : place + step;
    day = next;
    [first, last] = [Math.min(first, place), Math.max(last, place)];
    places.push(place);
  });
  if (unsure || last - first >= YEAR_DAYS) return { earlier: NONE_EARLIER, yearUnsure: true };
  const yearAt = (at: number) => Math.floor(places[at]! / YEAR_DAYS);
  const latest = rows.reduce((most, row, i) => (row.asked ? Math.max(most, yearAt(i)) : most), -Infinity);
  const earlier = rows.flatMap((row, i) => (row.asked && yearAt(i) < latest ? [row.key] : []));
  return { earlier: new Set(earlier), yearUnsure: false };
}

/**
 * «10.01, 15.01, 20.12, 22.12»: every row of the column runs one way and the only step over New Year the other way. Two
 * parts of one year with a long gap look the same as two years, so the rows do not tell which it is.
 */
function againstItsOrder(rows: readonly YearlessRow[]): boolean {
  const over: number[] = [];
  const plain: number[] = [];
  rows.slice(1).forEach(({ key }, i) => {
    const step = dayOfYear(key) - dayOfYear(rows[i]!.key);
    if (Math.abs(step) > HALF_YEAR_DAYS) over.push(-Math.sign(step));
    else if (step !== 0) plain.push(Math.sign(step));
  });
  return over.length === 1 && plain.length >= MIN_ORDER_STEPS && plain.every((sign) => sign === -over[0]!);
}

/** The columns read together, row by row: an operation of December posted in January crosses New Year in one row. */
function stepsOf(columns: readonly DateColumnFacts[]): ReturnType<typeof yearSteps> {
  const rows = columns.map(yearlessRows);
  if (rows.some(againstItsOrder)) return { earlier: NONE_EARLIER, yearUnsure: true };
  return yearSteps(rows.flat().sort((a, b) => a.row - b.row));
}

/**
 * The year of the dates the file gives none, as the year of the latest of them; dates before New Year step back where
 * the rows tell it. A year the period tells stays.
 */
export function answerYear(input: DateDecision, year: number): DateDecision {
  if (!Number.isInteger(year) || year < 1970 || year > 9999) return input;
  const steps = stepsOf(input.columns);
  const columns = input.columns.map((column) =>
    facts(column.rule, column.cells, column.role, { ...column.context, ...steps, year }),
  );
  return decision(columns, input.primary);
}

export interface YearOffer {
  readonly year: number;
  /** The example rows as this year dates them. */
  readonly dates: readonly { readonly row: number; readonly date: string }[];
}

const offers = new WeakMap<DateDecision, readonly YearOffer[]>();

/**
 * The years to offer for dates without one, the likeliest first: the years of the period, then from the upload back,
 * each only where it dates every asked row, none after the upload (FR 3: with a day to spare). Where every year leaves one
 * after it, those that date every row are offered all the same. While an order of day and month is open, years are offered only where every order
 * offers the same ones: until then the question about the order is the one to answer.
 */
export function yearOffers(input: DateDecision): readonly YearOffer[] {
  const known = offers.get(input);
  if (known) return known;
  const question = yearQuestion(input);
  if (!question) return [];
  const found = Object.freeze(offersOf(input, question.columns));
  offers.set(input, found);
  return found;
}

function offersOf(input: DateDecision, columns: readonly number[]): YearOffer[] {
  const order = dateQuestion(input);
  if (order) {
    const [first, ...rest] = order.variants.map((value) => yearOffers(answerDateOrder(input, value)));
    const same = rest.every(
      (other) => other.map(({ year }) => year).join() === first!.map(({ year }) => year).join(),
    );
    return same ? [...first!] : [];
  }
  const { earlier } = stepsOf(input.columns);
  const others = columns.map((at) => ({
    column: at,
    rows: yearlessRows(input.columns[at]!).filter((row) => row.asked),
  }));
  // The rows shown are of the column that holds the latest date: the year asked is the year of that one.
  const { column, rows: asked } =
    others.find(({ rows }) => rows.some((row) => !earlier.has(row.key))) ?? others[0]!;
  const { uploadedOn } = input.columns[column]!.context;
  const uploaded = yearOf(uploadedOn);
  const periodYears = [...new Set(others.flatMap(({ rows }) => rows.flatMap((row) => row.years)))].sort(
    (a, b) => b - a,
  );
  const recent = Array.from({ length: OFFERED_BACK + 1 }, (_, back) => uploaded - back);
  // The latest row of those in the later year, and one of the year before when the statement crosses New Year.
  const byDay = [...asked].sort((a, b) => dayOfYear(a.key) - dayOfYear(b.key));
  const late = byDay.filter((row) => !earlier.has(row.key)).at(-1) ?? byDay.at(-1)!;
  const early = byDay.find((row) => earlier.has(row.key));
  const shown = early ? [early.row, late.row].sort((a, b) => a - b) : [late.row];
  const lastDay = epochDay(uploadedOn) + UPLOAD_SLACK_DAYS;
  const past: YearOffer[] = [];
  const any: YearOffer[] = [];
  // The upload's year and the one before stand first; further back is looked only where none of them serves.
  const near = new Set([...periodYears, ...recent.slice(0, OFFERED_YEARS)]);
  for (const year of new Set([...near, ...recent])) {
    if (past.length >= OFFERED_YEARS || (!near.has(year) && past.some((offer) => near.has(offer.year))))
      break;
    const answered = answerYear(input, year).columns;
    // Every asked date of every column has to be one of the year; the first column's are shown.
    const every = others.flatMap(({ column, rows }) =>
      rows.map((row) => valueAt(answered[column]!, row.row)),
    );
    if (every.some((date) => date === null)) continue;
    const offer = {
      year,
      dates: shown.map((row) => ({ row, date: valueAt(answered[column]!, row)! })),
    };
    if (every.every((date) => epochDay(date!) <= lastDay)) past.push(offer);
    else if (any.length < OFFERED_YEARS) any.push(offer);
  }
  return past.length > 0 ? past : any;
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

export interface MainDates {
  /** The position among the date columns. */
  readonly column: number;
  /** One per record of the longest column; null where the main column gives no date. */
  readonly dates: readonly (string | null)[];
}

/**
 * FR 4: the date of every record, from the main column only. Null while the person has yet to choose that column or its
 * date order: no guess and no default stands in for the answer. The result carries no doubts: a caller also takes
 * `review` of the column (FR 7: only its rows with one reading are dated), `yearQuestion` (an open year is a null row)
 * and the marks of `readDateCell`.
 */
export function mainDates({ columns, primary }: DateDecision): MainDates | null {
  // Without a question there is at most one column to take, or all are the same.
  const chosen = primary ? primary.value : "0";
  const column = chosen === null ? undefined : columns[Number(chosen)];
  if (!column || isAsked(column)) return null;
  // «The same in all rows» is not certain yet: the answer about another column's order may tell them apart.
  if (primary?.basis === "proof" && columns.some(isAsked)) return null;
  const rows = columns.reduce((most, { cells }) => Math.max(most, cells.length), 0);
  return {
    column: Number(chosen),
    dates: Array.from({ length: rows }, (_, row) => valueAt(column, row)),
  };
}
