// ENG-07@engine FR 12, IMP-17@engine FR 2: the typed balance laid over a reading, after the worker — the start may be
// the app's own balance, which is known only once the date of the first operation is read. Pure.
import { currencyInfo, Decimal } from "@willowsum/domain-kernel";

import { QUESTION } from "../../domain/engine/status/decide.ts";
import { enteredDifference } from "../../domain/engine/status/entered.ts";
import type { EngineAccount, EnginePrevious, EngineReading } from "./types.ts";

export interface BalanceTarget {
  readonly currency: string;
  /** The date of the first operation the balance moves by. */
  readonly firstDay: string;
  readonly amounts: readonly string[];
  /** The printed opening balance; null — the file prints none that can be used. */
  readonly opening: string | null;
}

/**
 * What the balance can be typed for, or null: an account that holds money (how a debt is signed is not proven), one
 * table and one group in a currency of the account, «Не перевірено», nothing blocking open, and every operation that
 * moves the balance with its amount and date.
 */
export function balanceTarget(
  reading: EngineReading,
  account: (Pick<EngineAccount, "id" | "holds"> & { readonly currencies: readonly string[] }) | null,
): BalanceTarget | null {
  const [group, second] = reading.status.groups;
  if (reading.refused !== null || account?.holds !== "money" || !group || second) return null;
  if (reading.tables.length !== 1 || reading.blocks.length > 1) return null;
  if (group.account !== null && group.account !== account.id) return null;
  if (group.status !== "unverified" || reading.open.some(({ blocks }) => blocks)) return null;
  // A file that names no currency is in its account's, as the import takes it; several leave it unknown.
  const currency = group.currency ?? (account.currencies.length === 1 ? account.currencies[0]! : null);
  if (currency === null || !account.currencies.includes(currency)) return null;
  const operations = reading.tables[0]!.operations.filter(({ pending }) => !pending);
  if (operations.length === 0 || operations.some(({ amount, date }) => amount === null || date === null))
    return null;
  // ENG-06@engine FR 9: a sum calculated at the app's rate proves nothing and breaks nothing, a typed balance too.
  if (operations.some(({ rateDate }) => rateDate !== undefined)) return null;
  // ENG-03@engine FR 5: with a sum of zero a balance fits both directions, so it cannot prove one nobody answered.
  if (reading.tables[0]!.bySign && sumOf(operations).isZero()) return null;
  return {
    currency,
    firstDay: operations.map(({ date }) => date!).sort()[0]!,
    amounts: operations.map(({ amount }) => amount!),
    opening: group.opening,
  };
}

const sumOf = (operations: readonly { readonly amount: string | null }[]): Decimal =>
  operations.reduce((sum, { amount }) => sum.plus(new Decimal(amount!)), new Decimal("0"));

export interface KnownStarts {
  /** The account's balance before `firstDay` in the app; null — it has none. */
  readonly app: string | null;
  readonly previous: EnginePrevious | null;
}

/**
 * The reading with what may be typed (`balanceEntry`) and, when the person typed it, with its group proven or not. An
 * answer that cannot be used is listed as rejected. The start: the printed opening balance, else the app's, else the
 * typed one.
 */
export function withBalance(
  reading: EngineReading,
  target: BalanceTarget | null,
  typed: { readonly closing: string; readonly opening?: string } | undefined,
  known: KnownStarts,
): EngineReading {
  const sure = target && (target.opening ?? known.app);
  const balanceEntry = !target ? null : sure === null ? "closing-and-opening" : "closing";
  const made: EngineReading = { ...reading, balanceEntry };
  if (!typed) return made;
  const refused = (code: string): EngineReading => ({
    ...made,
    rejected: [...reading.rejected, { code, table: null, field: "balance" }],
  });
  if (!target) return refused("BALANCE_NOT_OFFERED");
  // As «Оновити залишок»: a figure with more decimals than its currency has is no balance.
  const places = currencyInfo(target.currency).minorUnits;
  if ([typed.closing, typed.opening ?? "0"].some((figure) => new Decimal(figure).decimalPlaces() > places))
    return refused("BALANCE_DECIMALS");
  if (sure !== null && typed.opening !== undefined) return refused("OPENING_KNOWN");
  const from = sure ?? typed.opening;
  if (from === undefined) return refused("OPENING_REQUIRED");
  const start = new Decimal(from!);
  const group = reading.status.groups[0]!;
  const difference = enteredDifference({
    start,
    amounts: target.amounts.map((amount) => new Decimal(amount)),
    closing: new Decimal(typed.closing),
    printed: group.closing === null ? null : new Decimal(group.closing),
  });
  const { previous } = known;
  const confirmed =
    previous !== null &&
    previous.currency === target.currency &&
    previous.closing !== null &&
    start.equals(previous.closing) &&
    previous.lastDate !== null &&
    previous.lastDate < target.firstDay;
  const status = difference === null ? "verified-by-person" : "mismatch";
  const proven =
    difference === null
      ? { status, reason: "covered", difference: null }
      : {
          status,
          reason: "check-failed",
          difference: { kind: "closing-balance", value: difference },
          question: QUESTION,
        };
  return {
    ...made,
    status: { ...reading.status, status, groups: [{ ...group, ...proven }] },
    entered: { closing: typed.closing, startConfirmed: target.opening !== null || confirmed },
  };
}
