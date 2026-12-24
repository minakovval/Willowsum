import type { EventFiller, StatementChecks, StatementEvent } from "../../file-parsers/index.ts";

/**
 * IMP-05@main-flows: an empty amount filled from a column of no role, by the person's explicit choice (decision
 * `fill-amount`: one column and one currency per file). Laid over the rows in `eventsInAccountCurrency`, before the
 * typed fields, so every reader takes one row; the sealed parse keeps the amount empty. Pure.
 */
export interface FillChoice {
  readonly column: number;
  readonly currency: string;
  /** The column's header as printed when the choice was made: the choice holds for that column only. */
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

/** The value the chosen column gives a row: none where its cell is empty or unreadable, or prints another currency. */
export function fillerOf(e: StatementEvent, column: number, currency: string): EventFiller | undefined {
  if (e.legs.length > 0) return undefined;
  const filler = e.fillers?.find((f) => f.column === column);
  return filler && (filler.printed?.includes(currency) ?? true) ? filler : undefined;
}

const SETTLED = new Set([
  "amount-unreadable",
  "currency-missing",
  "currency-not-in-account",
  "currency-unknown",
  "currency-ambiguous",
]);

/** The row with the amount of the chosen column; the row itself where the choice gives it none. */
export function withFilledAmount(e: StatementEvent, choice: FillChoice): FilledEvent {
  const filler = fillerOf(e, choice.column, choice.currency);
  if (!filler) return e;
  const rest = Object.fromEntries(
    Object.entries(e).filter(
      ([k]) => !["currencyAbsent", "currencyNamed", "currencyOfOperation"].includes(k),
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
    flags: e.flags.filter((f) => !SETTLED.has(f)),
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
  const listed = new Set(signs?.unconfirmed);
  const added = (fillChoice(review.batchFileId, decisions)?.unsure ?? []).filter((row) => !listed.has(row));
  if (added.length === 0) return review;
  const rows = added.map((row) => ({ row, basis: "majority" as const, confidence: 0.4, confirmed: false }));
  return {
    ...review,
    checks: {
      ...review.checks,
      signs: {
        ...signs,
        rows: [...signs.rows.filter((r) => !added.includes(r.row)), ...rows],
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
