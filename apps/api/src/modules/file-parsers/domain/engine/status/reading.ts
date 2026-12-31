// The status of what the search shows (ENG-07 FR 2, FR 8): one group per currency of the operations, the oldest first,
// with the figures the file prints beside them. A row that could not be read is an operation of an unknown amount, so
// no sum over it proves or breaks anything. Runs once per search, linear in the records for each currency.
import { Decimal } from "@willowsum/domain-kernel";

import type { BalanceMeaning } from "../direction/decide.ts";
import { oneWay } from "../facts/ties.ts";
import type { BalancePlace, CheckKind } from "../facts/checks.ts";
import type { LedgerRecord, RecordLedger } from "../ledger.ts";
import type { DecimalMark } from "../numbers/parse.ts";
import type { Broken, RoleSet } from "../search/enumerate.ts";
import type { Table } from "../search/roles.ts";
import { columnsOfAmount } from "../search/enumerate.ts";
import { isNoValue } from "../table/values.ts";
import {
  decideStatus,
  fileStatusOf,
  QUESTION,
  type FileStatus,
  type GroupStatus,
  type PreviousStatement,
  type PrintedFigures,
  type StatusGroup,
  type StatusOperation,
} from "./decide.ts";
import { belongs, daysOf, figureValue, printedFigures, type Days, type FigureLine } from "./figures.ts";

/** What the search shows, as far as the status reads it. */
interface ShownReading {
  readonly ledger: RecordLedger;
  readonly operations: readonly (Omit<StatusOperation, "date"> & {
    readonly date: string | null;
    readonly currency: string | null;
  })[];
  readonly chronological: readonly number[] | null;
}

/** The decimal mark the chosen columns are written with; null where they do not show one. */
export function markOf(table: Table, set: RoleSet): DecimalMark | null {
  const columns = [...columnsOfAmount(set.amount), ...(set.balance === null ? [] : [set.balance])];
  const marks = new Set(columns.flatMap((c) => table.figures.get(c)!.number.format?.decimal ?? []));
  const [mark] = marks;
  return marks.size === 1 ? mark! : null;
}

const ZERO = new Decimal("0");

/**
 * Whether the printed balance stands after its operation or before it: the one way most links add up in, told by the
 * signed amounts in this order. A link over an unknown amount says nothing.
 */
function placeOf(operations: readonly StatusOperation[], means: BalanceMeaning | null): BalancePlace | null {
  if (means === null) return null;
  const failures = (after: 0 | 1) => {
    let [links, failed, sum, known] = [0, 0, ZERO, true];
    let previous: Decimal | null = null;
    for (let row = 0; row < operations.length; row++) {
      const { balance } = operations[row]!;
      // The amounts between two balances: up to this row when printed after, from the other one when before.
      const moved = after ? operations[row] : operations[row - 1];
      if (previous && moved) {
        known &&= moved.amount !== null;
        sum = sum.plus(moved.amount ?? ZERO);
      }
      if (!balance) continue;
      if (previous && known) {
        links++;
        const expected: Decimal = means === "money" ? previous.plus(sum) : previous.minus(sum);
        if (!expected.equals(balance)) failed++;
      }
      [previous, sum, known] = [balance, ZERO, true];
    }
    return { links, failed };
  };
  const [after, before] = [failures(1), failures(0)];
  const fits = (own: typeof after, other: typeof after) =>
    own.links > 0 && own.failed * 2 < own.links && (other.links === 0 || own.failed < other.failed);
  return fits(after, before) ? "after" : fits(before, after) ? "before" : null;
}

/**
 * A total of no known kind (`ledger.failedChecks`) that no run of rows ending above it gives, by all of them or one
 * sign, as the amounts are printed: a total of a page, a day or the whole file is one of these, whatever totals stand
 * between. Where a column of marks or a second amount column holds the direction, the printed signs tell no total.
 */
function wrongTotals({
  cells,
  reading,
  lines,
  amountColumns,
  marked,
}: ReadingStatusInput): NonNullable<StatusGroup["unmatched"]> {
  const failed = new Set(reading.ledger.failedChecks);
  for (const line of lines) failed.delete(line.record);
  if (failed.size === 0 || marked || amountColumns.length !== 1) return [];
  const rows = reading.ledger.records.filter((record) => record.class === "operation");
  const sums = { net: ZERO, in: ZERO, out: ZERO };
  const keys = ["net", "in", "out"] as const;
  const seen = { net: new Set(["0"]), in: new Set(["0"]), out: new Set(["0"]) };
  const found: NonNullable<StatusGroup["unmatched"]>[number][] = [];
  let at = 0;
  for (const own of reading.ledger.records) {
    if (!failed.has(own.index)) continue;
    for (; at < rows.length && rows[at]!.index < own.index; at++) {
      const amount = rows[at]!.amount ?? ZERO;
      const way = amount.isNegative() ? "out" : "in";
      sums.net = sums.net.plus(amount);
      sums[way] = sums[way].plus(amount.abs());
      for (const key of keys) seen[key].add(sums[key].toString());
    }
    const value = own.amount;
    // Two figures of one line are not one total.
    const printed = amountColumns.filter((column) => !isNoValue(cells[own.index]![column] ?? ""));
    if (!value || printed.length !== 1 || at === 0) continue;
    const given = keys.some(
      (key) =>
        seen[key].has(sums[key].minus(value).toString()) || seen[key].has(sums[key].plus(value).toString()),
    );
    if (given) continue;
    const nearest = keys
      .map((key) => sums[key])
      .reduce((a, b) => (value.minus(b).abs().lessThan(value.minus(a).abs()) ? b : a));
    found.push({ record: own.index, value, computed: nearest });
  }
  return found;
}

/** Records that may move money and are no operation of the reading: their amounts are unknown. */
function unreadOf({ reading, lines, setAside }: ReadingStatusInput): number[] {
  const unread = new Set(setAside);
  const figures = new Set(lines.map((line) => line.record));
  for (const record of reading.ledger.records) {
    const harmless = record.reason === "total-does-not-match" || record.reason === "no-amount";
    if (record.class === "unrecognised" && !harmless && !figures.has(record.index)) unread.add(record.index);
  }
  for (const { record } of reading.operations) unread.delete(record);
  return [...unread];
}

export interface ReadingStatusInput {
  readonly cells: readonly (readonly string[])[];
  readonly reading: ShownReading;
  readonly lines: readonly FigureLine[];
  /** The balances are below zero and printed without a sign, the figure lines with them (`search/overdrawn.ts`). */
  readonly below?: true;
  readonly amountColumns: readonly number[];
  /** A column of marks or types tells the direction of the amounts. */
  readonly marked: boolean;
  readonly mark: DecimalMark | null;
  /** The statement period, where the file prints one that reads in one way. */
  readonly period?: Days["period"];
  /** Rows that print no amount of the account. */
  readonly setAside: readonly number[];
  readonly account: string | null;
  readonly balanceMeans: BalanceMeaning | null;
  readonly previous: PreviousStatement | null;
  readonly breaks: Broken | null;
  readonly difference: string | null;
}

/** A break told without the amounts of the operations (IMP-17 FR 3), with its difference and place. */
export function brokenStatus(
  account: string | null,
  currency: string | null,
  review: readonly number[],
  difference: string,
  kind: "balance-chain" | "closing-balance" = "balance-chain",
): FileStatus {
  return fileStatusOf([
    Object.freeze({
      account,
      currency,
      status: "mismatch" as const,
      reason: "check-failed" as const,
      difference: Object.freeze({ kind, value: difference }),
      review: Object.freeze([...review]),
      unreconciled: Object.freeze([]),
      checks: Object.freeze([]),
      question: QUESTION,
      closing: null,
      opening: null,
    }),
  ]);
}

export const placeOfBreak = ({ from, to }: Broken): readonly number[] => [from, to];

const isEnd = (kind: string): boolean => kind === "opening" || kind === "closing" || kind === "balanceOn";

/** The opening and closing figures below zero where the balances of the rows are. */
function sunk(figures: PrintedFigures, { below }: ReadingStatusInput): PrintedFigures {
  if (!below) return figures;
  const under = (figure: PrintedFigures["opening"]) =>
    figure && "value" in figure ? { ...figure, value: figure.value.abs().negated() } : figure;
  return { ...figures, opening: under(figures.opening) ?? null, closing: under(figures.closing) ?? null };
}

/**
 * What explains the number of a balance on a date in this group: the opening or closing figure a passed check compared,
 * on a day not after the first operation or not before the last one, and in a proven chain the balance after each row,
 * keyed by the day of the row.
 */
function explained(
  { operations, figures, balancePlace, balanceMeans }: StatusGroup,
  { checks }: GroupStatus,
) {
  const passed = (kind: CheckKind) => checks.some((check) => check.kind === kind && check.state === "passed");
  const span = daysOf(
    operations.map(({ date }) => date),
    null,
  );
  const isEndOn = (end: "opening" | "closing", value: Decimal, on: string) => {
    const figure = figures[end];
    if (!span || !passed(`${end}-balance`) || !figure || !("value" in figure)) return false;
    return figure.value.equals(value) && (end === "opening" ? on <= span.first : on >= span.last);
  };
  const days = new Set<string>();
  if (passed("balance-chain")) {
    for (const { date, amount, balance } of operations) {
      if (!date || !balance) continue;
      // Printed before its row, the balance still has the amount of the row to take.
      const after =
        balancePlace === "after"
          ? balance
          : amount && (balanceMeans === "debt" ? balance.minus(amount) : balance.plus(amount));
      if (after) days.add(`${date}:${after.toString()}`);
    }
  }
  return (value: Decimal, on: string) =>
    isEndOn("opening", value, on) || isEndOn("closing", value, on) || days.has(`${on}:${value.toString()}`);
}

/**
 * ENG-07 FR 2, FR 4: a balance on a date that is unread money but for being a figure line (`unreadOf`), and that no
 * group it may speak of explains, may be a lost operation. None of those groups is «verified»; where it may speak of
 * none, no group is.
 */
function doubtedByDated(
  { reading, lines }: ReadingStatusInput,
  groups: readonly StatusGroup[],
  status: FileStatus,
  values: ReadonlyMap<string, Decimal>,
): FileStatus {
  // A line with no number where amounts stand («no-amount») is no money. A total that nothing adds up to stays in:
  // `wrongTotals` leaves figure lines out.
  const loose = new Set(
    reading.ledger.records
      .filter((record) => record.class === "unrecognised" && record.reason !== "no-amount")
      .map((record) => record.index),
  );
  for (const { record } of reading.operations) loose.delete(record);
  const dated = lines.filter((line) => line.kind === "balanceOn" && loose.has(line.record));
  if (dated.length === 0) return status;
  const several = groups.length > 1;
  const explains = groups.map((group, i) => explained(group, status.groups[i]!));
  const doubted = new Set<number>();
  for (const line of dated) {
    const value = values.get(`${line.record}:${line.column}`);
    const own = [...groups.keys()].filter((i) => belongs(line, { currency: groups[i]!.currency, several }));
    if (own.length > 0 && value && own.some((i) => explains[i]!(value, line.on!))) continue;
    for (const i of own.length > 0 ? own : groups.keys()) doubted.add(i);
  }
  return fileStatusOf(
    status.groups.map((group, i) =>
      doubted.has(i) && group.status === "verified"
        ? Object.freeze({ ...group, status: "unverified" as const, reason: "amount-unknown" as const })
        : group,
    ),
  );
}

export function statusOf(input: ReadingStatusInput): FileStatus {
  const { reading, lines, mark, account, balanceMeans } = input;
  const chrono = reading.chronological;
  const unread = unreadOf(input);
  const byRecord = new Map(reading.operations.map((operation) => [operation.record, operation]));
  const moments = new Map(reading.ledger.records.map((record) => [record.index, record.moment]));
  const way = chrono && oneWay(chrono, (record) => moments.get(record));
  const rising = !!way?.rising;
  const falling = !!way?.falling;
  // An unread row has a place only in a file that runs one way; elsewhere no balance is placed.
  const placed = !!chrono && (unread.length === 0 || rising !== falling);
  const order = [...(chrono ?? byRecord.keys()), ...unread];
  if (placed && unread.length > 0) order.sort((a, b) => (rising ? a - b : b - a));

  const currencies = [...new Set(reading.operations.map((operation) => operation.currency))];
  const several = currencies.length > 1;
  const operationRecords = new Set(byRecord.keys());
  // A line that reads as a figure of the statement and as an operation: its amount is not taken for money.
  // A balance on a date or under its label is no figure in a row of an operation, so it doubts nothing.
  const doubtful = new Set(
    lines
      .filter((line) => line.kind !== "balanceOn" && line.above === undefined)
      .map((line) => line.record)
      .filter((record) => operationRecords.has(record)),
  );
  // The records the checks name, by their index in the file.
  const records: LedgerRecord[] = [];
  for (const record of reading.ledger.records) records[record.index] = record;
  const groups = currencies.map((currency): StatusGroup => {
    const operations = order.flatMap((record): StatusOperation[] => {
      const own = byRecord.get(record);
      if (own && own.currency !== currency) return [];
      const made = {
        record,
        date: own?.date ?? null,
        amount: doubtful.has(record) ? null : (own?.amount ?? null),
        balance: own?.balance ?? null,
      };
      records[record] = {
        ...(records[record] ?? { index: record, reason: "no-amount", marks: [], continuationOf: null }),
        class: "operation",
        date: made.date,
        amount: made.amount,
        balance: made.balance,
      };
      return [made];
    });
    return {
      account,
      currency,
      operations,
      balancePlace: placed ? placeOf(operations, balanceMeans) : null,
      balanceMeans,
      figures: sunk(
        printedFigures(
          lines,
          { mark, means: balanceMeans, operations: operationRecords, currency, several },
          daysOf(
            operations.map(({ date }) => date),
            input.period ?? null,
          ),
        ),
        input,
      ),
      // While the account is not known, no statement is the previous one of it.
      previous: account === null ? null : input.previous,
      unmatched: several || unread.length > 0 ? [] : wrongTotals(input),
      orderUnknown: !placed,
    };
  });
  const values = new Map(
    lines.flatMap((line) => {
      const printed = figureValue(line, mark, balanceMeans);
      const value = printed && input.below && isEnd(line.kind) ? printed.abs().negated() : printed;
      return value ? [[`${line.record}:${line.column}`, value] as const] : [];
    }),
  );
  const decided = decideStatus({
    ledger: { records },
    groups,
    cellAt: (record, column) => values.get(`${record}:${column}`) ?? null,
  });
  const status = doubtedByDated(input, groups, decided, values);
  // The break the search told stands, unless a group already does not add up: one difference for one break.
  return !input.breaks || status.status === "mismatch"
    ? status
    : brokenStatus(
        account,
        several ? null : (currencies[0] ?? null),
        placeOfBreak(input.breaks),
        input.difference!,
      );
}
