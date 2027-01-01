// One cell as a date (ENG-04 FR 1, FR 6): every order of day, month and year its writing admits. The year stays as
// written and the century or the missing year is the column's to tell. A cell is bounded and no expression here
// backtracks more than over that bound, so the work is linear.
import { eraYear } from "../../calendars.ts";
import { MAX_SHAPED_CHARS, unmarkedText } from "../table/shape.ts";
import { stripInvisible } from "../text/clean.ts";
import { exists } from "./calendar.ts";
import { isDoubtfulMonth, monthOfName } from "./month-names.ts";

export const DATE_ORDERS = ["dmy", "mdy", "ymd", "ydm"] as const;
export type DateOrder = (typeof DATE_ORDERS)[number];

export interface Candidate {
  readonly order: DateOrder;
  /** As written, or null for a date without a year. */
  readonly year: number | null;
  readonly month: number;
  readonly day: number;
}

export interface ParsedDate {
  /** Empty for a date that is in no calendar («31.02.2026»). */
  readonly candidates: readonly Candidate[];
  /** Why the writing itself tells the order; null when the column has to. */
  readonly own: "year-first" | "month-name" | null;
  /** The year has two digits. */
  readonly short: boolean;
  readonly era: boolean;
  /** The month's name is another month in a language outside the set. */
  readonly doubtfulMonth: boolean;
  /**
   * For a date without a year whose day may stand last («Mar-26», «03/26»): that number when it has two digits, so could
   * be a year, else -1. Null for any other writing.
   */
  readonly trailing: number | null;
  /** «26-Mar-03»: the date if the first number were the year. */
  readonly yearInFront: Candidate | null;
}

const ZONE = String.raw`(?: ?(?:Z|[+-](?:0\d|1[0-4]):?[0-5]\d))?`;
/** The time and the zone are cut off and never applied: the printed day stays (FR 6). */
const TIME = new RegExp(
  String.raw`[ T](?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?: ?[AP]M)?${ZONE}$`,
  "i",
);
/** «2026 р.», the word «year» after a date; only after a digit: «15 бер.» and «15 Mar.» end in a month's name. */
const YEAR_WORD = /(?<=\d) ?(?:р|г|r)\.$/;
const COMPACT =
  /^(\d{4})(\d{2})(\d{2})(?:(?:[01]\d|2[0-3])[0-5]\d(?:[0-5]\d(?:\.\d{1,3})?)?(?:\[[^\]]{1,12}\])?)?$/;
/** The last year of a closed era. Heisei stays open: old programs still print it after 2019. */
const LAST_ERA_YEAR: Readonly<Record<string, number>> = { 昭和: 64, S: 64, 大正: 15, T: 15, 明治: 45, M: 45 };
const YEAR_FIRST = /^(\d{4})(\. ?|[./-])(\d{1,2})\2(\d{1,2})\.?$/;
const YEAR_FIRST_CJK = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/;
const ERA = /^(令和|平成|昭和|大正|明治|[RHSTM])\.?(\d{1,2})[./年-](\d{1,2})[./月-](\d{1,2})日?$/;
const NUMERIC = /^(\d{1,2})(\. ?|[./-])(\d{1,2})\2(\d{1,4})$/;
const YEARLESS = /^(\d{1,2})(?:\.(\d{1,2})\.?|[/-](\d{1,2}))$/;
const DAY_NAME =
  /^(\d{1,2})(?:\.? |[-./])(?:de |del )?(\p{L}{2,14})\.?(?:(?: de | del |,? |[-./])(\d{4}|\d{2}))?$/u;
const NAME_DAY = /^(\p{L}{2,14})\.?[ ./-](\d{1,2})(?:(?:, ?|[ ./-])(\d{4}|\d{2}))?$/u;
const YEAR_NAME = /^(\d{4})(?:\. |[ ./-])(\p{L}{2,14})\.?[ ./-](\d{1,2})\.?$/u;

const candidate = (order: DateOrder, year: number | null, month: number, day: number): Candidate[] =>
  exists(null, month, day) && (year === null || year >= 0) ? [{ order, year, month, day }] : [];

const own = (
  why: ParsedDate["own"],
  candidates: Candidate[],
  more: Partial<ParsedDate> = {},
): ParsedDate => ({
  candidates,
  own: why,
  short: false,
  era: false,
  doubtfulMonth: false,
  trailing: null,
  yearInFront: null,
  ...more,
});

const trailingYear = (digits: string): number => (digits.length === 2 ? Number(digits) : -1);

/** A year of four digits; fewer than a thousand is no year of a statement. */
const fullYear = (digits: string): number => (Number(digits) >= 1000 ? Number(digits) : -1);

function yearFirst(core: string): ParsedDate | null {
  const compact = COMPACT.exec(core);
  if (compact) {
    const year = Number(compact[1]);
    // Eight digits are also a number of a document: only a plausible year makes them a date.
    if (year < 1900 || year > 2700) return null;
    return own("year-first", candidate("ymd", year, Number(compact[2]), Number(compact[3])));
  }
  const written = YEAR_FIRST.exec(core);
  const cjk = written ? null : YEAR_FIRST_CJK.exec(core);
  const parts = written ? [written[1]!, written[3]!, written[4]!] : cjk?.slice(1);
  if (parts) {
    return own("year-first", candidate("ymd", fullYear(parts[0]!), Number(parts[1]), Number(parts[2])));
  }
  const era = ERA.exec(core);
  if (!era) return null;
  const n = Number(era[2]);
  // A year the era never had is no date, not a year of the next era.
  if (n < 1 || n > (LAST_ERA_YEAR[era[1]!] ?? 99)) return null;
  const year = eraYear(era[1]!, n)!;
  return own("year-first", candidate("ymd", year, Number(era[3]), Number(era[4])), { era: true });
}

function named(core: string): ParsedDate | null {
  const build = (order: DateOrder, name: string, day: string, year: string | undefined) => {
    const month = monthOfName(name);
    if (month === null) return null;
    const short = year?.length === 2;
    const value = year === undefined ? null : short ? Number(year) : fullYear(year);
    const turned = order === "dmy" && short && day.length === 2;
    return own("month-name", candidate(order, value, month, Number(day)), {
      short,
      doubtfulMonth: isDoubtfulMonth(name),
      trailing: order === "mdy" && year === undefined ? trailingYear(day) : null,
      yearInFront: turned ? (candidate("ymd", Number(day), month, Number(year))[0] ?? null) : null,
    });
  };
  const dayFirst = DAY_NAME.exec(core);
  if (dayFirst) return build("dmy", dayFirst[2]!, dayFirst[1]!, dayFirst[3]);
  const monthFirst = NAME_DAY.exec(core);
  if (monthFirst) return build("mdy", monthFirst[1]!, monthFirst[2]!, monthFirst[3]);
  const year = YEAR_NAME.exec(core);
  return year && build("ymd", year[2]!, year[3]!, year[1]);
}

/** Digits alone: the column has to tell which is the day, the month and the year. */
function numeric(core: string): ParsedDate | null {
  const yearless = YEARLESS.exec(core);
  if (yearless) {
    const [a, b] = [Number(yearless[1]), Number(yearless[2] ?? yearless[3])];
    return own(null, [...candidate("dmy", null, b, a), ...candidate("mdy", null, a, b)], {
      trailing: trailingYear(yearless[2] ?? yearless[3]!),
    });
  }
  const found = NUMERIC.exec(core);
  if (!found) return null;
  const [first, second, third] = [found[1]!, found[3]!, found[4]!];
  const [a, b, c] = [Number(first), Number(second), Number(third)];
  const candidates: Candidate[] = [];
  if (third.length === 4) {
    candidates.push(...candidate("dmy", fullYear(third), b, a), ...candidate("mdy", fullYear(third), a, b));
  } else {
    if (third.length === 2) candidates.push(...candidate("dmy", c, b, a), ...candidate("mdy", c, a, b));
    if (first.length === 2 && third.length <= 2) {
      candidates.push(...candidate("ymd", a, b, c), ...candidate("ydm", a, c, b));
    }
  }
  return own(null, candidates, { short: third.length !== 4 });
}

/**
 * One reading asks for the same cell many times, and a column of dates holds few different ones. A cell
 * reads by its text alone. The bound keeps the memory small whatever the file.
 */
const MAX_KEPT = 1_000;
const kept = new Map<string, ParsedDate>();

/** Null for a cell that is no date: unknown writing, a look-alike or an invisible character inside. */
export function parseDate(cell: string): ParsedDate | null {
  if (cell.length > MAX_SHAPED_CHARS) return null;
  const known = kept.get(cell);
  if (known) return known;
  const parsed = readDate(cell);
  if (parsed) {
    if (kept.size >= MAX_KEPT) kept.clear();
    kept.set(cell, parsed);
  }
  return parsed;
}

function readDate(cell: string): ParsedDate | null {
  // Direction marks around a cell are dropped; inside it they could join or part digits.
  // By code points: a tag character takes two code units.
  const chars = Array.from(cell.trim());
  let start = 0;
  let end = chars.length;
  while (start < end && stripInvisible(chars[start]!).trim() === "") start++;
  while (end > start && stripInvisible(chars[end - 1]!).trim() === "") end--;
  const inner = chars.slice(start, end).join("");
  if (stripInvisible(inner) !== inner) return null;
  const core = unmarkedText(inner).normalize("NFC").replace(TIME, "").replace(YEAR_WORD, "");
  return yearFirst(core) ?? numeric(core) ?? named(core);
}
