import { Decimal } from "@willowsum/domain-kernel";
import type { EventFiller, StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { maskNumbers } from "../domain/index.ts";
import { maskText } from "./mask-text.ts";

/**
 * IMP-05@main-flows: an empty amount filled from a column of no role, by the person's explicit choice (decision
 * `fill-amount`: one column and one currency per file). Laid over the rows in `eventsInAccountCurrency`, before the
 * typed fields, so every reader takes one row; the sealed parse keeps the amount empty. Pure.
 */
export interface FillChoice {
  readonly column: number;
  readonly currency: string;
  /** The column's header (`keptHeader`) when the choice was made: the choice holds for that column only. */
  readonly header: string;
  /** The rows whose filled amount has no direction the column prints: unconfirmed, never guessed. */
  readonly unsure: readonly number[];
}

export interface Filled {
  readonly column: number;
  readonly header: string;
  readonly amount: string;
  readonly currency: string;
}

export type FilledEvent = StatementEvent & { readonly filled?: Filled };

export const filledOf = (e: StatementEvent) => (e as FilledEvent).filled;

/** A batch's decision as far as filling needs it (`review.ts` `Decided`, which imports this file). */
interface FillDecided {
  readonly decision: {
    readonly kind: string;
    readonly fileId?: string | null;
    readonly column?: number | null;
    readonly currency?: string | null;
    readonly header?: string;
    readonly unsure?: readonly number[];
  };
}

/** The choice for one file; null — none (a decision with `column: null` takes it back). */
export function fillChoice(fileId: string, decisions: readonly FillDecided[]): FillChoice | null {
  const d = decisions.find(
    (x) => x.decision.kind === "fill-amount" && x.decision.fileId === fileId,
  )?.decision;
  return d?.column && d.currency
    ? { column: d.column, currency: d.currency, header: d.header ?? "", unsure: d.unsure ?? [] }
    : null;
}

const cleanHeader = (header: string): string => header.replace(/\p{Cc}/gu, " ").replace(/\p{Cs}/gu, "\uFFFD");

/**
 * The header as a decision keeps it, unsealed: an account or card number masked as in any text of a file (NFR-01 FR 5,
 * ENG-05@engine AC 15), and no character the database refuses in a JSON text.
 */
export const keptHeader = (header: string): string => maskText(cleanHeader(header));

/** Is `kept` the header of a stored decision — as kept now, or as one saved before kept it (`maskNumbers` only)? */
export const isKeptHeader = (kept: string, header: string): boolean =>
  kept === keptHeader(header) || kept === maskNumbers(cleanHeader(header));

/**
 * The values of a row that may fill its amount. Never a zero: the apply would leave the row out unnoticed instead of
 * showing it without an amount. Never a number the mask hides (a card's or an account's): it is no amount.
 */
export const usableFillers = (e: Pick<StatementEvent, "fillers">): readonly EventFiller[] =>
  (e.fillers ?? []).filter((f) => !new Decimal(f.amount).isZero() && maskNumbers(f.amount) === f.amount);

/** The value the chosen column gives a row: none where its cell is empty or unreadable, or prints another currency. */
export function fillerOf(e: StatementEvent, column: number, currency: string): EventFiller | undefined {
  if (e.legs.length > 0) return undefined;
  const filler = usableFillers(e).find((f) => f.column === column);
  return filler && (filler.printed?.includes(currency) ?? true) ? filler : undefined;
}

const SETTLED = new Set([
  "amount-unreadable",
  "currency-missing",
  "currency-not-in-account",
  "currency-unknown",
  "currency-ambiguous",
]);

const feeOfNoCurrency = (e: StatementEvent): boolean =>
  e.fee !== null && e.fee.currency === null && !new Decimal(e.fee.amount).isZero();

/** The row with the amount of the chosen column; the row itself where the choice gives it none. */
export function withFilledAmount(e: StatementEvent, choice: FillChoice): FilledEvent {
  const filler = fillerOf(e, choice.column, choice.currency);
  if (!filler) return e;
  const rest = Object.fromEntries(
    Object.entries(e).filter(
      ([k]) =>
        !["currencyAbsent", "currencyNamed", "currencyOfOperation"].includes(k) &&
        // A fee of no known currency is not in the chosen one: without its basis the row is refused as `fee`.
        !(k === "feeIncluded" && e.fee?.currency === null),
    ),
  ) as unknown as StatementEvent;
  const { currency } = choice;
  return {
    ...rest,
    currency,
    // In the chosen currency, whatever the row's own is: another account currency takes it in a wallet of its own.
    legs: [{ amount: filler.amount, currency }],
    currencyMark: null,
    // The balance printed was in the row's currency.
    balance: e.currency === currency ? e.balance : null,
    // A fee whose currency nobody read is never taken in the chosen one: the row stays the fee's question.
    flags: [
      ...e.flags.filter((f) => !SETTLED.has(f) && f !== "fee-unreadable"),
      ...(e.flags.includes("fee-unreadable") || feeOfNoCurrency(e) ? (["fee-unreadable"] as const) : []),
    ],
    filled: { column: choice.column, header: choice.header, amount: filler.amount, currency },
  };
}

/**
 * The review with the unconfirmed directions of the filled rows among its unconfirmed signs, so «Перевірка», the
 * readiness and the «перевернути знак» decisions take them as any other. Never stored; adding twice adds nothing.
 */
export function withFilledSigns<R extends { readonly batchFileId: string; readonly checks: StatementChecks }>(
  review: R,
  decisions: readonly FillDecided[],
): R {
  const { signs } = review.checks;
  const unsure = fillChoice(review.batchFileId, decisions)?.unsure ?? [];
  if (unsure.length === 0) return review;
  const listed = new Set(signs.unconfirmed);
  const added = unsure.filter((row) => !listed.has(row));
  if (added.length === 0) return review;
  const now = new Set(added);
  const rows = added.map((row) => ({ row, basis: "majority" as const, confidence: 0.4, confirmed: false }));
  return {
    ...review,
    checks: {
      ...review.checks,
      signs: {
        ...signs,
        rows: [...signs.rows.filter((r) => !now.has(r.row)), ...rows],
        unconfirmed: [...signs.unconfirmed, ...added],
      },
    },
  };
}

/**
 * The review a decision is checked against (never stored): also the chosen currency is one the file has, so «+ додати ще
 * валюту» takes it, for a file already bound to an account too.
 */
export function underFill<
  R extends {
    readonly batchFileId: string;
    readonly accountId: string | null;
    readonly accountCurrency: string | null;
    readonly checks: StatementChecks;
  },
>(review: R, decisions: readonly FillDecided[]): R {
  const choice = fillChoice(review.batchFileId, decisions);
  if (!choice) return review;
  const under = withFilledSigns(review, decisions);
  const { account, currencies } = under.checks;
  const foreign = review.accountId !== null && review.accountCurrency !== choice.currency;
  return {
    ...under,
    checks: {
      ...under.checks,
      currencies: [...(currencies ?? []), choice.currency],
      account:
        foreign && account.status !== "mismatch" ? { ...account, status: "mismatch" as const } : account,
    },
  };
}

interface FillDecidedAt extends FillDecided {
  readonly slot: string;
  readonly decidedAt: Date;
}

/**
 * The rows of an unconfirmed direction that the file's choice filled after the decision on the group «знак не
 * підтверджено» was made: that decision was about other rows and answers nothing for these.
 */
export function filledAfterGroup(fileId: string, decisions: readonly FillDecidedAt[]): ReadonlySet<number> {
  const choice = fillChoice(fileId, decisions);
  if (!choice || choice.unsure.length === 0) return new Set();
  const at = (slot: string) => decisions.find((d) => d.slot === slot)?.decidedAt;
  const group = at(`group:${fileId}:review`) ?? at("group:batch:review");
  const filled = at(`fill-amount:${fileId}`);
  return new Set(group && filled && group < filled ? choice.unsure : []);
}

/** The same choice as the stored one (or none, as before): sending it again changes nothing. */
export function sameFill(
  fileId: string,
  now: readonly FillDecided[],
  before: readonly FillDecided[],
): boolean {
  const [a, b] = [fillChoice(fileId, now), fillChoice(fileId, before)];
  return a?.column === b?.column && a?.currency === b?.currency;
}
