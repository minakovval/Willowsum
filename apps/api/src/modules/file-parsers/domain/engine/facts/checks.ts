// The checks of the file's printed figures (ENG-07 FR 1, FR 3, FR 4). The state is computed here from what is compared,
// and a figure the engine computed from the same rows cannot be the reference.
import { AMOUNT_MAX_INTEGER_DIGITS, AMOUNT_MAX_SCALE, type Decimal } from "@willowsum/domain-kernel";

import type { LedgerRecord, RecordLedger } from "../ledger.ts";
import type { BalanceMeaning, Unavailable } from "./figure-types.ts";
import { FactsError } from "./rule.ts";
import { timeOrder } from "./ties.ts";

export const CHECK_KINDS = [
  "opening-balance",
  "closing-balance",
  "balance-chain",
  "turnover-in",
  "turnover-out",
  "count-in",
  "count-out",
  "previous-closing-balance",
  "printed-total",
  "count-all",
] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];
export type CheckState = "passed" | "failed" | "impossible";

/** Where a reference figure comes from. There is no «computed»: such a figure proves nothing (ENG-07 FR 3). */
export type Reference =
  | {
      readonly origin: "printed";
      readonly record: number;
      readonly value: Decimal;
      /** The cell that prints it, for a line whose figure the ledger does not read as its own. */
      readonly column?: number;
    }
  | { readonly origin: "previous-statement" | "person"; readonly value: Decimal };

/** A reference as a check keeps it: the figure is an exact decimal string, so a check can leave the parse worker. */
export type CheckReference =
  | { readonly origin: "printed"; readonly record: number; readonly value: string; readonly column?: number }
  | { readonly origin: "previous-statement" | "person"; readonly value: string };

export type { BalanceMeaning, Unavailable };

/** Whether a row's printed balance is the one after its operation or before it. */
export type BalancePlace = "after" | "before";

declare const computedHere: unique symbol;

export interface Check {
  /** A type brand: only this file makes a check, so no caller writes its state. */
  readonly [computedHere]: true;
  readonly kind: CheckKind;
  readonly account: string | null;
  readonly currency: string | null;
  readonly state: CheckState;
  readonly because: "equal" | "differs" | Unavailable;
  /** The reference minus what the rows give, exact; for a chain, at its first break. Null unless failed. */
  readonly difference: string | null;
  /** The records to look at when failed: for a chain, where it breaks. */
  readonly records: readonly number[];
  /**
   * The records of a chain whose amount no link covers: up to and including the first printed balance, after the last
   * one, and around a figure out of range. A chain can pass with some: the file status (row 11 of the plan) must count
   * them and never read «passed» as «every row covered». Empty for every other check.
   */
  readonly unlinked: readonly number[];
  /** Null for a chain, whose references are the rows' own printed balances, and when there is none. */
  readonly reference: CheckReference | null;
}

interface Scope {
  readonly account: string | null;
  readonly currency: string | null;
}

export interface FigureComparison extends Scope {
  readonly kind: Exclude<CheckKind, "balance-chain">;
  /** What the rows give; null when it cannot be told. */
  readonly computed: Decimal | null;
  readonly reference: Reference | { readonly unavailable: Unavailable };
  readonly records?: readonly number[];
  /** The operations of this account and currency, where the file holds several: an end balance is one of their ends. */
  readonly operations?: readonly number[];
  /**
   * The two operations at the ends of the chain, where rows of one printed moment were put in the order of their
   * balances (ENG-06 FR 3): the file order no longer says which rows those are.
   */
  readonly ends?: readonly number[];
  /** The number the file prints in a cell, read by the file's rule: what a reference to one cell is checked against. */
  readonly cellAt?: (record: number, column: number) => Decimal | null;
}

type Ledger = Pick<RecordLedger, "records">;
type Result = Pick<Check, "state" | "because" | "difference" | "records" | "reference">;

/** Freezes copies, so nothing the caller still holds changes a check. */
const check = (
  kind: CheckKind,
  { account, currency }: Scope,
  { records, reference, ...result }: Result,
  unlinked: readonly number[] = [],
): Check =>
  Object.freeze({
    kind,
    account,
    currency,
    ...result,
    records: Object.freeze([...records]),
    unlinked: Object.freeze([...unlinked]),
    reference: reference && Object.freeze({ ...reference }),
  }) as Check;

const impossible = (because: Unavailable): Result => ({
  state: "impossible",
  because,
  difference: null,
  records: [],
  reference: null,
});

/**
 * What an amount can be stored as. Sums of such figures are exact in `Decimal`; a longer one is rounded, and a rounded
 * equality proves nothing (a non-finite one fails too). A caller whose sum went through a longer figure gives
 * `computed` as null.
 */
const isExact = (value: Decimal): boolean =>
  value.e < AMOUNT_MAX_INTEGER_DIGITS && value.decimalPlaces() <= AMOUNT_MAX_SCALE;

/**
 * The first and the last operation with a printed balance, of this account and currency if named. The ledger
 * keeps file order, which may run from old to new or from new to old, so either end may hold the opening or the
 * closing balance; a row between them holds neither.
 */
function isEndBalance(ledger: Ledger, record: LedgerRecord, { operations, ends }: FigureComparison): boolean {
  if (ends) return ends.includes(record.index);
  const own = operations
    ? [...operations].sort((a, b) => a - b).map((i) => ledger.records[i])
    : ledger.records;
  const printed = own.filter((r) => r?.class === "operation" && r.balance !== null);
  return record === printed[0] || record === printed.at(-1);
}

/**
 * A printed reference is a figure the ledger itself read in that very record, as its balance or its amount: in a
 * balance, total, intro or footer line, or in a total that did not add up; or, naming a cell, the number that cell
 * prints in any record that is no operation. The `amount` of a line with two amount columns is their sum, not one
 * printed figure. In an operation only its printed balance is one, never its own amount, and only at an end of the
 * file.
 */
function isPrintedAt(ledger: Ledger, record: LedgerRecord, input: FigureComparison, value: Decimal): boolean {
  const same = (read: Decimal | null) => read !== null && read.equals(value);
  if (record.class === "operation") {
    const balanceKind = input.kind === "opening-balance" || input.kind === "closing-balance";
    return balanceKind && same(record.balance) && isEndBalance(ledger, record, input);
  }
  const figureLine =
    record.class === "unrecognised"
      ? record.reason === "total-does-not-match"
      : ["balance", "total", "intro", "footer"].includes(record.class);
  return figureLine && (same(record.balance) || same(record.amount));
}

export function compareFigures(ledger: Ledger, input: FigureComparison): Check {
  const { kind, computed, reference } = input;
  if ("unavailable" in reference) return check(kind, input, impossible(reference.unavailable));
  const { origin, value } = reference;
  const record = reference.origin === "printed" ? ledger.records[reference.record] : undefined;
  let printed = false;
  if (reference.origin === "printed") {
    const { column } = reference;
    printed =
      column !== undefined && record?.class !== "operation"
        ? (input.cellAt?.(reference.record, column)?.equals(value) ?? false)
        : record !== undefined && isPrintedAt(ledger, record, input, value);
  }
  if (!printed && origin !== "previous-statement" && origin !== "person") {
    throw new FactsError("REFERENCE_NOT_PRINTED", record?.index ?? null);
  }
  if (computed === null) return check(kind, input, impossible("rows-unread"));
  if (!isExact(computed) || !isExact(value)) {
    return check(kind, input, impossible("figure-out-of-range"));
  }
  const equal = computed.equals(value);
  return check(kind, input, {
    state: equal ? "passed" : "failed",
    because: equal ? "equal" : "differs",
    difference: equal ? null : value.minus(computed).toFixed(),
    records: equal ? [] : (input.records ?? []),
    reference: { ...reference, value: value.toFixed() },
  });
}

/**
 * Previous printed balance + the amounts since = the next printed balance, along operation records given oldest first.
 * A debt moves against the amounts; a balance printed before its operation leaves that amount to the next link.
 * Records without a link are named in `unlinked`. A figure out of range gives no link: the chain is then impossible,
 * unless it breaks elsewhere. A break names the row whose link does not hold: the later one, or with balances before the
 * operation the earlier one.
 */
export function checkBalanceChain(
  ledger: Ledger,
  input: Scope & {
    readonly records: readonly number[];
    /** «after» and «money» when not given; null when not known. */
    readonly balancePlace?: BalancePlace | null;
    readonly balanceMeans?: BalanceMeaning | null;
    /** Takes an operation without an amount: its link then tells nothing. Else such a record is refused. */
    readonly unread?: boolean;
  },
): Check {
  if (input.balancePlace === null || input.balanceMeans === null) {
    const printed = input.records.some((index) => (ledger.records[index]?.balance ?? null) !== null);
    const because = printed ? "meaning-unknown" : "no-printed-figure";
    return check("balance-chain", input, impossible(because), input.records);
  }
  const before = input.balancePlace === "before";
  const debt = input.balanceMeans === "debt";
  const seen = new Set<number>();
  const breaks: number[] = [];
  const unlinked: number[] = [];
  let difference: Decimal | null = null;
  let previous: { readonly value: Decimal; readonly index: number } | null = null;
  /** What the operations after the previous printed balance add up to; null before the first of them. */
  let since: Decimal | null = null;
  // The records after the previous printed balance, linked only if another one follows.
  let waiting: number[] = [];
  let hole = false;
  let links = 0;
  let outOfRange = false;
  let unread = false;
  const restart = (linked: boolean) => {
    if (!linked) for (const skipped of waiting) unlinked.push(skipped);
    waiting = [];
    since = null;
    hole = false;
  };
  // ENG-06 FR 3: operations of one printed moment are linked in the order their balances follow.
  const ordered = timeOrder(
    ledger.records,
    input.records,
    input.balancePlace ?? "after",
    input.balanceMeans ?? "money",
  ).sequence;
  for (const index of ordered) {
    const record = ledger.records[index];
    if (record?.class !== "operation" || (record.amount === null && !input.unread) || seen.has(index)) {
      throw new FactsError("CHAIN_RECORD_INVALID", index);
    }
    seen.add(index);
    const { amount, balance } = record;
    if ((amount !== null && !isExact(amount)) || (balance !== null && !isExact(balance))) {
      outOfRange = true;
      waiting.push(index);
      restart(false);
      previous = null;
      continue;
    }
    const carry = () => {
      waiting.push(index);
      if (amount === null) hole = true;
      else if (since === null) since = debt ? amount.negated() : amount;
      else since = debt ? since.minus(amount) : since.plus(amount);
    };
    if (!before) carry();
    if (balance !== null) {
      const linked = previous !== null && !hole;
      unread ||= hole;
      if (linked) {
        links += 1;
        const off = balance.minus(since === null ? previous!.value : previous!.value.plus(since));
        if (!off.isZero()) {
          breaks.push(before ? previous!.index : index);
          difference ??= off;
        }
      }
      restart(linked);
      previous = { value: balance, index };
    }
    if (before) carry();
  }
  unread ||= hole;
  restart(false);
  if (difference === null && (outOfRange || links === 0)) {
    const because = outOfRange ? "figure-out-of-range" : unread ? "rows-unread" : "no-printed-figure";
    return check("balance-chain", input, impossible(because), unlinked);
  }
  return check(
    "balance-chain",
    input,
    {
      state: difference === null ? "passed" : "failed",
      because: difference === null ? "equal" : "differs",
      difference: difference?.toFixed() ?? null,
      records: breaks,
      reference: null,
    },
    unlinked,
  );
}

/** «неможлива» is never passed (ENG-07 FR 1). */
export const isPassed = (given: Check): boolean => given.state === "passed";
