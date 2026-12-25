// The checks of the file's printed figures (ENG-07 FR 1, FR 3, FR 4). The state is computed here from what is compared,
// and a figure the engine computed from the same rows cannot be the reference.
import { AMOUNT_MAX_INTEGER_DIGITS, AMOUNT_MAX_SCALE, Decimal } from "@willowsum/domain-kernel";

import type { LedgerRecord, RecordLedger } from "../ledger.ts";
import { FactsError } from "./rule.ts";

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
] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];
export type CheckState = "passed" | "failed" | "impossible";

/** Where a reference figure comes from. There is no «computed»: such a figure proves nothing (ENG-07 FR 3). */
export type Reference =
  | { readonly origin: "printed"; readonly record: number; readonly value: Decimal }
  | { readonly origin: "previous-statement" | "person"; readonly value: Decimal };

/** A reference as a check keeps it: the figure is an exact decimal string, so a check can leave the parse worker. */
export type CheckReference =
  | { readonly origin: "printed"; readonly record: number; readonly value: string }
  | { readonly origin: "previous-statement" | "person"; readonly value: string };

export type Unavailable =
  "no-printed-figure" | "figure-unreadable" | "figure-out-of-range" | "rows-unread" | "periods-overlap";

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
 * The first and the last operation with a printed balance. The ledger keeps file order, which may run from old to new or
 * from new to old, so either end may hold the opening or the closing balance; a row between them holds neither.
 */
function isEndBalance(ledger: Ledger, record: LedgerRecord): boolean {
  const printed = ledger.records.filter((r) => r.class === "operation" && r.balance !== null);
  return record === printed[0] || record === printed.at(-1);
}

/**
 * A printed reference is a figure the ledger itself read in that very record, as its balance or its amount: in a
 * balance, total, intro or footer line, or in a total that did not add up. A record where the ledger read neither is
 * refused; naming a single cell as the reference comes with row 11 of the plan. Until then the `amount` of a line with
 * two amount columns is their sum, not one printed figure. In an operation only its printed balance is one, never its
 * own amount, and only at an end of the file.
 */
function isPrintedAt(ledger: Ledger, record: LedgerRecord, kind: CheckKind, value: Decimal): boolean {
  const same = (read: Decimal | null) => read !== null && read.equals(value);
  if (record.class === "operation") {
    const balanceKind = kind === "opening-balance" || kind === "closing-balance";
    return balanceKind && same(record.balance) && isEndBalance(ledger, record);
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
  const printed = origin === "printed" && record !== undefined && isPrintedAt(ledger, record, kind, value);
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
 * Records without a link are named in `unlinked`. A figure out of range gives no link: the chain is then impossible,
 * unless it breaks elsewhere.
 *
 * Limit: a balance is read as the one after its operation. A file that prints the balance before the operation
 * (ENG-06 FR 3) fails here; the place of the balance is searched in row 10 of the plan.
 */
export function checkBalanceChain(
  ledger: Ledger,
  input: Scope & { readonly records: readonly number[] },
): Check {
  const seen = new Set<number>();
  const breaks: number[] = [];
  const unlinked: number[] = [];
  let difference: Decimal | null = null;
  let previous: Decimal | null = null;
  let since = new Decimal("0");
  // The records after the previous printed balance, linked only if another one follows.
  let waiting: number[] = [];
  let links = 0;
  let outOfRange = false;
  for (const index of input.records) {
    const record = ledger.records[index];
    if (record?.class !== "operation" || record.amount === null || seen.has(index)) {
      throw new FactsError("CHAIN_RECORD_INVALID", index);
    }
    seen.add(index);
    waiting.push(index);
    if (!isExact(record.amount) || (record.balance !== null && !isExact(record.balance))) {
      outOfRange = true;
      for (const skipped of waiting) unlinked.push(skipped);
      waiting = [];
      previous = null;
      since = new Decimal("0");
      continue;
    }
    since = since.plus(record.amount);
    if (record.balance === null) continue;
    if (previous === null) {
      for (const skipped of waiting) unlinked.push(skipped);
    } else {
      links += 1;
      const off = record.balance.minus(previous.plus(since));
      if (!off.isZero()) {
        breaks.push(index);
        difference ??= off;
      }
    }
    waiting = [];
    previous = record.balance;
    since = new Decimal("0");
  }
  for (const skipped of waiting) unlinked.push(skipped);
  if (difference === null && (outOfRange || links === 0)) {
    const because = outOfRange ? "figure-out-of-range" : "no-printed-figure";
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
