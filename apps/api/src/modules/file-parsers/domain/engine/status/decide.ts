// Whether a file is verified (ENG-07 FR 2, FR 4, FR 8, FR 13; IMP-17 FR 1, FR 3): each account and currency on its
// own, the file takes the worst. «Verified» needs printed figures that cover the amount of every operation; in doubt a
// check is impossible and the status «unverified». Pure and linear in the operations; reading the figures out of the
// file is the caller's.
import type { Breaks } from "./breaks.ts";
import { looksOf, type Looks } from "./looks.ts";
import { AMOUNT_MAX_INTEGER_DIGITS, AMOUNT_MAX_SCALE, Decimal } from "@willowsum/domain-kernel";

import {
  checkBalanceChain,
  compareFigures,
  type BalanceMeaning,
  type BalancePlace,
  type Check,
  type CheckKind,
  type Reference,
  type Unavailable,
} from "../facts/checks.ts";
import type { PrintedFigure, PrintedFigures } from "../facts/figure-types.ts";
import { FactsError } from "../facts/rule.ts";
import { timeOrder } from "../facts/ties.ts";
import type { LedgerRecord, RecordLedger } from "../ledger.ts";

export interface StatusOperation {
  readonly record: number;
  /** ISO date; null when the file gives none. */
  readonly date: string | null;
  /**
   * Signed: what comes in is positive. Null when the amount or its direction is not known: the caller signs an amount
   * only by a proof or the person's answer, never by a word or a header.
   */
  readonly amount: Decimal | null;
  /** The balance printed in the operation's row. */
  readonly balance: Decimal | null;
}

export type { PrintedFigure, PrintedFigures };

export interface PreviousStatement {
  readonly account: string | null;
  readonly currency: string | null;
  readonly closing: Decimal | null;
  /** The date of its last operation. */
  readonly lastDate: string | null;
  /** Its rows, oldest first, each with the balance after it. */
  readonly rows: readonly { readonly date: string; readonly balance: Decimal | null }[];
}

export interface StatusGroup {
  readonly account: string | null;
  readonly currency: string | null;
  /** Oldest first. */
  readonly operations: readonly StatusOperation[];
  readonly balancePlace: BalancePlace | null;
  readonly balanceMeans: BalanceMeaning | null;
  readonly figures: PrintedFigures;
  readonly previous: PreviousStatement | null;
  /** Printed totals of no known kind that nothing adds up to, each with the sum of the rows nearest to it. */
  readonly unmatched?: readonly {
    readonly record: number;
    readonly value: Decimal;
    readonly computed: Decimal;
  }[];
  /** Which operation is the older is not known: the caller gives no place of a balance. */
  readonly orderUnknown?: boolean;
}

export interface StatusInput {
  readonly ledger: Pick<RecordLedger, "records">;
  readonly groups: readonly StatusGroup[];
  readonly cellAt?: (record: number, column: number) => Decimal | null;
}

/** From the best to the worst (ENG-07 FR 2). «verified-by-person» comes with the entered balance (FR 12). */
const STATUSES = ["verified", "verified-by-person", "unverified", "mismatch"] as const;
export type VerificationStatus = (typeof STATUSES)[number];

export type StatusReason =
  | "covered"
  | "check-failed"
  | "no-operations"
  /** A state of rows is an open field (FR 10). */
  | "state-open"
  /** A printed count or turnover agrees only if rows set aside by their state are counted in an unknown way. */
  | "state-figure"
  | "amount-unknown"
  | "meaning-unknown"
  | "periods-overlap"
  | "order-unknown"
  | "figure-unreadable"
  | "figure-out-of-range"
  | "no-printed-figure"
  | "not-covered";

/** IMP-17 FR 1: a blocking question of the review step; neither variant is chosen. */
export interface MismatchQuestion {
  readonly key: "balance-mismatch";
  readonly variants: readonly ["apply-and-update-balance", "apply-without-balance-update"];
  readonly chosen: null;
}

export interface GroupStatus {
  readonly account: string | null;
  readonly currency: string | null;
  readonly status: VerificationStatus;
  readonly reason: StatusReason;
  /** The printed figure minus what the rows give, from the check named; null unless a check failed. */
  readonly difference: { readonly kind: CheckKind; readonly value: string } | null;
  /** The records to look at. No balancing row is ever added. */
  readonly review: readonly number[];
  /** FR 13: end rows of a chain that no other passed check covers; a note that asks for no review. */
  readonly unreconciled: readonly number[];
  /**
   * A gap in the history (IMP-05): the printed opening balance minus the closing one of the previous statement. A
   * notice, never a failed check; absent without a gap.
   */
  readonly gap?: string;
  /** IMP-17@engine: the places the balances of the rows break, of a mismatch; absent in a reading stored earlier. */
  readonly breaks?: Breaks;
  /** IMP-17@engine: what a balance mismatch looks like; absent — not told, the question stays. */
  readonly looks?: Looks;
  readonly checks: readonly Check[];
  readonly question: MismatchQuestion | null;
  /**
   * The closing balance as printed, the one the checks compare with: its own figure, else the balance of the last row.
   * Null — none is printed, or it is not known to be money of the account.
   */
  readonly closing: string | null;
  /** The opening balance as a line of its own prints it, under `closing`'s conditions; never one taken from the rows. */
  readonly opening: string | null;
}

export interface FileStatus {
  readonly status: VerificationStatus;
  readonly groups: readonly GroupStatus[];
}

export const QUESTION: MismatchQuestion = Object.freeze({
  key: "balance-mismatch",
  variants: Object.freeze(["apply-and-update-balance", "apply-without-balance-update"] as const),
  chosen: null,
});

/** The order the difference is taken in: the closing balance first, the counts, which are no money, last. */
const ORDER: readonly CheckKind[] = [
  "closing-balance",
  "balance-chain",
  "previous-closing-balance",
  "opening-balance",
  "turnover-in",
  "turnover-out",
  "printed-total",
  "count-in",
  "count-out",
  "count-all",
];
const BALANCE_KINDS = ORDER.slice(0, 4);

const isExact = (value: Decimal): boolean =>
  value.e < AMOUNT_MAX_INTEGER_DIGITS && value.decimalPlaces() <= AMOUNT_MAX_SCALE;

const ZERO = new Decimal("0");
/** Makes a comparison «figure-out-of-range». */
const TOO_LONG = new Decimal(Infinity);

/** A balance at a place among the operations: after `at` of them. `row` is the operation that prints it. */
interface Anchor {
  readonly at: number;
  readonly value: Decimal;
  readonly row?: number;
}

/**
 * The balance the previous statement gives before the first operation of this file (FR 2): its closing one, or with an
 * overlap the balance of its last row before the first day here.
 */
function previousStart(group: StatusGroup): { value: Decimal; later?: true } | { unavailable: Unavailable } {
  const { previous, operations } = group;
  const none = { unavailable: "no-printed-figure" } as const;
  const overlap = { unavailable: "periods-overlap" } as const;
  if (!previous || operations.length === 0 || group.currency === null) return none;
  if (previous.account !== group.account || previous.currency !== group.currency) return none;
  let first: string | null = null;
  for (const { date } of operations) {
    // An undated operation may fall inside the previous period.
    if (date === null) return overlap;
    if (first === null || date < first) first = date;
  }
  if (previous.lastDate === null) return overlap;
  if (first! > previous.lastDate) return previous.closing ? { value: previous.closing, later: true } : none;
  let balance: Decimal | null = null;
  let last = "";
  for (const row of previous.rows) {
    // Rows out of order show no balance at the start of the overlap.
    if (row.date < last) return overlap;
    last = row.date;
    if (row.date < first!) balance = row.balance;
  }
  return balance ? { value: balance } : overlap;
}

function inTime(ledger: Pick<RecordLedger, "records">, group: StatusGroup): StatusGroup["operations"] {
  const { operations, balanceMeans, balancePlace } = group;
  if (balanceMeans === null || balancePlace === null) return operations;
  const byRecord = new Map(operations.map((operation) => [operation.record, operation]));
  const records: LedgerRecord[] = [];
  for (const { record, amount, balance } of operations) {
    const own = ledger.records[record];
    if (own) records[record] = { ...own, amount, balance };
  }
  const listed = operations.map((operation) => operation.record);
  const { sequence } = timeOrder(records, listed, balancePlace, balanceMeans);
  return sequence === listed ? operations : sequence.map((record) => byRecord.get(record)!);
}

function groupStatus({ ledger, cellAt }: StatusInput, group: StatusGroup): GroupStatus {
  const { account, currency, balanceMeans, balancePlace, figures } = group;
  // ENG-06 FR 3: the operations of one printed moment stand in the order their balances follow.
  const operations = inTime(ledger, group);
  const n = operations.length;
  const all = operations.map((operation) => operation.record);
  for (const record of all) {
    if (ledger.records[record]?.class !== "operation") throw new FactsError("CHAIN_RECORD_INVALID", record);
  }
  const own = new Set(all);

  // The change of the balance over the first i operations, and how many of them cannot be added.
  const sums = [ZERO];
  const unknown = [0];
  const long = [0];
  for (const { amount } of operations) {
    const size = amount !== null && isExact(amount) ? amount : null;
    const sum = sums.at(-1)!;
    sums.push(size === null ? sum : balanceMeans === "debt" ? sum.minus(size) : sum.plus(size));
    unknown.push(unknown.at(-1)! + (amount === null ? 1 : 0));
    long.push(long.at(-1)! + (amount !== null && size === null ? 1 : 0));
  }
  /** The balance at `to` as `anchor` and the rows between give it. */
  const carried = (anchor: Anchor, to: number): Decimal | null => {
    const [from, until] = anchor.at < to ? [anchor.at, to] : [to, anchor.at];
    if (unknown[until]! > unknown[from]!) return null;
    if (long[until]! > long[from]! || !isExact(anchor.value)) return TOO_LONG;
    const change = sums[until]!.minus(sums[from]!);
    return anchor.at < to ? anchor.value.plus(change) : anchor.value.minus(change);
  };

  /**
   * A figure taken from a row of these operations is that row's balance, which the chain already has: it is not
   * independent and covers nothing. The same figure of one line is not both the opening and the closing.
   */
  const independent = (figure: PrintedFigure | null | undefined) =>
    figure && !("record" in figure && own.has(figure.record)) ? figure : null;
  const opening = independent(figures.opening);
  let closing = independent(figures.closing);
  if (opening && closing && "record" in opening && "record" in closing) {
    if (opening.record === closing.record && opening.value.equals(closing.value)) closing = null;
  }

  // With printed moments the operations here are in the order of the chain, which gives its ends.
  const printedAt =
    balancePlace !== null && all.some((record) => ledger.records[record]!.moment !== undefined)
      ? operations.filter((operation) => operation.balance !== null)
      : [];
  const chainEnds = printedAt.length > 0 ? [printedAt[0]!.record, printedAt.at(-1)!.record] : undefined;

  const rows: Anchor[] = [];
  if (balancePlace !== null && balanceMeans !== null) {
    operations.forEach(({ balance }, row) => {
      if (balance !== null) rows.push({ at: balancePlace === "after" ? row + 1 : row, value: balance, row });
    });
  }
  const atStart = opening && "value" in opening ? { at: 0, value: opening.value } : undefined;
  const atEnd = closing && "value" in closing ? { at: n, value: closing.value } : undefined;
  let previous = previousStart(group);
  // Another printed opening after the previous statement ended is a gap in the history (IMP-05), not a mismatch.
  const ownStart = atStart && isExact(atStart.value) ? atStart.value : null;
  let gap: string | null = null;
  if ("value" in previous && previous.later && ownStart && !ownStart.equals(previous.value)) {
    if (isExact(previous.value)) gap = ownStart.minus(previous.value).toFixed();
    previous = { unavailable: "periods-gap" };
  }
  const fromPrevious = "value" in previous ? { at: 0, value: previous.value } : undefined;

  const checks: Check[] = [];
  // Operations a passed check other than the chain covers.
  const covered = new Uint8Array(n);
  const review = new Set<number>();
  const turnoverRecords = new Set<number>();

  const compare = (
    kind: Exclude<CheckKind, "balance-chain">,
    reference: Reference | { readonly unavailable: Unavailable },
    computed: Decimal | null,
    records: readonly number[],
  ): Check => {
    const scope = {
      account,
      currency,
      kind,
      computed,
      records,
      operations: all,
      ...(chainEnds && { ends: chainEnds }),
    };
    const made = compareFigures(ledger, { ...scope, reference, ...(cellAt ? { cellAt } : {}) });
    checks.push(made);
    return made;
  };

  /** One balance equality: `figure` against what `anchor` and the rows between give at its place. */
  const balanceCheck = (
    kind: "opening-balance" | "closing-balance" | "previous-closing-balance",
    figure: Reference | { readonly unavailable: Unavailable },
    at: number,
    anchor: Anchor | undefined,
  ) => {
    let reference = figure;
    if ("value" in figure) {
      if (balanceMeans === null) reference = { unavailable: "meaning-unknown" };
      else if (!anchor) reference = { unavailable: "no-printed-figure" };
    }
    const row = anchor?.row;
    const records = row === undefined ? all : at === 0 ? all.slice(0, row + 1) : all.slice(row);
    const computed = anchor ? carried(anchor, at) : null;
    const made = compare(kind, reference, computed, records);
    if (made.state === "passed") covered.fill(1, Math.min(at, anchor!.at), Math.max(at, anchor!.at));
    if (made.state === "failed") for (const record of made.records) review.add(record);
  };
  const printed = (figure: PrintedFigure | null) =>
    !figure
      ? ({ unavailable: "no-printed-figure" } as const)
      : "unavailable" in figure
        ? figure
        : ({ origin: "printed", ...figure } as const);

  // The chain names its records by their index, so they are laid out by it.
  const chainRecords: LedgerRecord[] = [];
  for (const { record, amount, balance } of operations) {
    chainRecords[record] = { ...ledger.records[record]!, amount, balance };
  }
  const chain = checkBalanceChain(
    { records: chainRecords },
    { account, currency, records: all, balancePlace, balanceMeans, unread: true },
  );
  checks.push(chain);
  if (chain.state === "failed") for (const record of chain.records) review.add(record);

  balanceCheck("opening-balance", printed(opening), 0, rows[0] ?? atEnd);
  balanceCheck("closing-balance", printed(closing), n, rows.at(-1) ?? atStart ?? fromPrevious);
  balanceCheck(
    "previous-closing-balance",
    "value" in previous ? { origin: "previous-statement", value: previous.value } : previous,
    0,
    rows[0] ?? atStart ?? atEnd,
  );

  // Turnovers and counts by direction. A zero has no direction, so it leaves the counts untold.
  const total = { in: ZERO, out: ZERO };
  const count = { in: 0, out: 0 };
  const side: { in: number[]; out: number[] } = { in: [], out: [] };
  let longTotal = false;
  let zero = false;
  for (const { record, amount } of operations) {
    if (amount === null) continue;
    if (amount.isZero()) {
      zero = true;
      continue;
    }
    const way = amount.isNegative() ? "out" : "in";
    longTotal ||= !isExact(amount);
    total[way] = total[way].plus(amount.abs());
    count[way] += 1;
    side[way].push(record);
  }
  const read = unknown[n] === 0;
  const turnovers = (["in", "out"] as const).map((way) => {
    const byWay = [
      [`turnover-${way}`, way === "in" ? figures.turnoverIn : figures.turnoverOut],
      [`count-${way}`, way === "in" ? figures.countIn : figures.countOut],
    ] as const;
    return byWay.map(([kind, figure]) => {
      const counts = kind.startsWith("count");
      let computed: Decimal | null = counts ? new Decimal(count[way]) : total[way];
      if (!read || (counts && zero)) computed = null;
      else if (!counts && longTotal) computed = TOO_LONG;
      // By size: a statement may print what goes out with a minus or without.
      if (computed && figure && "value" in figure && figure.value.isNegative()) computed = computed.negated();
      const made = compare(kind, printed(figure ?? null), computed, side[way]);
      if (made.state === "failed") for (const record of made.records) turnoverRecords.add(record);
      return made;
    })[0]!;
  });
  // Both turnovers hold every amount between them.
  if (turnovers.every((made) => made.state === "passed")) covered.fill(1);

  // The count of all operations proves no money: it covers nothing.
  if (figures.countAll) {
    compare("count-all", printed(figures.countAll), read ? new Decimal(n.toString()) : null, all);
  }

  for (const { record, value, computed } of group.unmatched ?? []) {
    const made = compare("printed-total", { origin: "printed", record, value }, computed, [record]);
    if (made.state === "failed") review.add(record);
  }

  const ends = new Set<number>();
  if (chain.state === "passed") {
    const printedRows = operations.flatMap((operation, row) => (operation.balance === null ? [] : [row]));
    const [first, last] = [printedRows[0]!, printedRows.at(-1)!];
    const unlinked = new Set(chain.unlinked);
    operations.forEach(({ record, amount }, row) => {
      const end = row <= first || row >= last;
      if (end && amount !== null && !covered[row] && unlinked.has(record)) ends.add(record);
    });
  }

  const failed = ORDER.flatMap((kind) => checks.find((c) => c.kind === kind && c.state === "failed") ?? []);
  const unlinked = new Set(chain.unlinked);
  const linked = (row: number) => chain.state === "passed" && !unlinked.has(all[row]!);
  const full = read && all.every((_, row) => covered[row] === 1 || linked(row));
  // Without an operation only an opening and a closing balance that agree say anything.
  const holds = n > 0 ? full : checks.some((c) => c.kind === "closing-balance" && c.state === "passed");
  const because = (reason: Unavailable) => checks.some((c) => c.because === reason);
  const nothingPrinted =
    Object.values(figures).every((figure) => !figure) && operations.every((o) => o.balance === null);
  const reason: StatusReason =
    failed.length > 0
      ? "check-failed"
      : holds
        ? "covered"
        : n === 0
          ? "no-operations"
          : !read
            ? "amount-unknown"
            : because("meaning-unknown")
              ? "meaning-unknown"
              : because("periods-overlap")
                ? "periods-overlap"
                : group.orderUnknown && operations.some((o) => o.balance !== null)
                  ? "order-unknown"
                  : because("figure-unreadable")
                    ? "figure-unreadable"
                    : because("figure-out-of-range")
                      ? "figure-out-of-range"
                      : nothingPrinted
                        ? "no-printed-figure"
                        : "not-covered";
  const worst = failed[0];
  const lastRow =
    balancePlace === "after" && !group.orderUnknown ? (operations.at(-1)?.balance ?? null) : null;
  const printedEnd = closing && "value" in closing ? closing.value : lastRow;
  const off = failed.find((c) => BALANCE_KINDS.includes(c.kind));
  const figure = (at: Anchor | undefined) => (at && isExact(at.value) ? at.value : null);
  const looks =
    off && balanceMeans !== null
      ? looksOf({
          operations,
          place: balancePlace,
          means: balanceMeans,
          orderUnknown: group.orderUnknown === true,
          opening: figure(atStart),
          closing: figure(atEnd),
          difference: new Decimal(off.difference!),
        })
      : null;
  return Object.freeze({
    account,
    currency,
    ...(looks && { looks }),
    status: worst ? "mismatch" : holds ? "verified" : "unverified",
    reason,
    difference: worst ? Object.freeze({ kind: worst.kind, value: worst.difference! }) : null,
    // The turnovers point at a whole direction: only when no balance says where to look.
    review: Object.freeze([...(review.size > 0 ? review : turnoverRecords)].sort((a, b) => a - b)),
    unreconciled: Object.freeze([...ends]),
    ...(gap !== null && { gap }),
    checks: Object.freeze(checks),
    question: failed.some((c) => BALANCE_KINDS.includes(c.kind)) ? QUESTION : null,
    closing: balanceMeans === "money" && printedEnd && isExact(printedEnd) ? printedEnd.toFixed() : null,
    opening: balanceMeans === "money" && atStart && isExact(atStart.value) ? atStart.value.toFixed() : null,
  });
}

export function decideStatus(input: StatusInput): FileStatus {
  return fileStatusOf(input.groups.map((group) => groupStatus(input, group)));
}

/** The file takes the worst status of its groups. */
export function fileStatusOf(made: readonly GroupStatus[]): FileStatus {
  const worst = made.reduce((rank, group) => Math.max(rank, STATUSES.indexOf(group.status)), -1);
  // A file without a group has nothing verified.
  return Object.freeze({
    status: worst < 0 ? "unverified" : STATUSES[worst]!,
    groups: Object.freeze(made),
  });
}
