// The checks of the file's printed figures (ENG-07 FR 1, FR 3, FR 4). The state is computed here from what is compared,
// and a figure the engine computed from the same rows cannot be the reference.
import { Decimal } from "@willowsum/domain-kernel";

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

export type Unavailable = "no-printed-figure" | "figure-unreadable" | "rows-unread" | "periods-overlap";

declare const computedHere: unique symbol;

export interface Check {
  /** A type brand: only this file makes a check, so no caller writes its state. */
  readonly [computedHere]: true;
  readonly kind: CheckKind;
  readonly account: string | null;
  readonly currency: string | null;
  readonly state: CheckState;
  readonly because: "equal" | "differs" | Unavailable;
  /** The reference minus what the rows give; for a chain, at its first break. Null unless failed. */
  readonly difference: Decimal | null;
  /** The records to look at when failed: for a chain, where it breaks. */
  readonly records: readonly number[];
  /** Null for a chain, whose references are the rows' own printed balances, and when there is none. */
  readonly reference: Reference | null;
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

const check = (kind: CheckKind, { account, currency }: Scope, result: Result): Check =>
  Object.freeze({ kind, account, currency, ...result }) as Check;

const impossible = (because: Unavailable): Result => ({
  state: "impossible",
  because,
  difference: null,
  records: [],
  reference: null,
});

/**
 * A printed figure stands in a balance, total, intro or footer line, or in a total that did not add up. In an operation
 * only its printed balance is one, never its own amount.
 */
function isPrintedAt(record: LedgerRecord, kind: CheckKind, value: Decimal): boolean {
  if (record.class === "operation") {
    const balanceKind = kind === "opening-balance" || kind === "closing-balance";
    return balanceKind && (record.balance?.equals(value) ?? false);
  }
  if (record.class === "unrecognised") return record.reason === "total-does-not-match";
  return ["balance", "total", "intro", "footer"].includes(record.class);
}

export function compareFigures(ledger: Ledger, input: FigureComparison): Check {
  const { kind, computed, reference } = input;
  if ("unavailable" in reference) return check(kind, input, impossible(reference.unavailable));
  const { origin, value } = reference;
  const record = reference.origin === "printed" ? ledger.records[reference.record] : undefined;
  const printed = origin === "printed" && record !== undefined && isPrintedAt(record, kind, value);
  if (!printed && origin !== "previous-statement" && origin !== "person") {
    throw new FactsError("REFERENCE_NOT_PRINTED", record?.index ?? null);
  }
  if (computed === null) return check(kind, input, impossible("rows-unread"));
  const equal = computed.equals(value);
  return check(kind, input, {
    state: equal ? "passed" : "failed",
    because: equal ? "equal" : "differs",
    difference: equal ? null : value.minus(computed),
    records: equal ? [] : [...(input.records ?? [])],
    reference,
  });
}

/**
 * Previous printed balance + the amounts since = the next printed balance, along operation records given oldest first.
 * Rows before the first and after the last printed balance have no link: what that means is the file status's.
 */
export function checkBalanceChain(
  ledger: Ledger,
  input: Scope & { readonly records: readonly number[] },
): Check {
  const seen = new Set<number>();
  const breaks: number[] = [];
  let difference: Decimal | null = null;
  let previous: Decimal | null = null;
  let since = new Decimal("0");
  let links = 0;
  for (const index of input.records) {
    const record = ledger.records[index];
    if (record?.class !== "operation" || record.amount === null || seen.has(index)) {
      throw new FactsError("CHAIN_RECORD_INVALID", index);
    }
    seen.add(index);
    since = since.plus(record.amount);
    if (record.balance === null) continue;
    if (previous !== null) {
      links += 1;
      const off = record.balance.minus(previous.plus(since));
      if (!off.isZero()) {
        breaks.push(index);
        difference ??= off;
      }
    }
    previous = record.balance;
    since = new Decimal("0");
  }
  if (links === 0) return check("balance-chain", input, impossible("no-printed-figure"));
  return check("balance-chain", input, {
    state: difference === null ? "passed" : "failed",
    because: difference === null ? "equal" : "differs",
    difference,
    records: breaks,
    reference: null,
  });
}

/** «неможлива» is never passed (ENG-07 FR 1). */
export const isPassed = (given: Check): boolean => given.state === "passed";
