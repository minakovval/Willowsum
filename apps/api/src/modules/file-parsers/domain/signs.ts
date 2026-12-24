import { Decimal } from "@willowsum/domain-kernel";
import type { StatementAnalysis } from "./analysis.ts";
import type { StatementEvents } from "./events.ts";

/**
 * Why the engine believes a row's sign (IMP-05@PoC FR 5, FR 6, AC4, AC5): the bases, the strongest first. A sign held
 * only by the bank's profile, the card's features or the majority is «знак не підтверджено» (confidence ≤ 0.6) and
 * the row goes to the separate group «потребує перегляду». A printed minus in a column that prints both signs is a
 * basis of its own, below the debit and credit columns (Рішення ведучого, 2026-11-19). The chain and «opening + rows =
 * closing» prove the tie of the columns, not the direction of a positive amount: see `balanceDoubt` (#2487).
 */
export const SIGN_BASES = [
  "balance-chain",
  "totals",
  "direction-word",
  "debit-credit",
  "printed-both-signs",
  "profile",
  "card",
  "majority",
] as const;
export type SignBasis = (typeof SIGN_BASES)[number];

/** The bases that do not confirm a sign (FR 5). */
const WEAK: ReadonlySet<SignBasis> = new Set(["profile", "card", "majority"]);
export const SIGN_CONFIDENCE: Readonly<Record<SignBasis, number>> = {
  "balance-chain": 0.95,
  totals: 0.9,
  "direction-word": 0.85,
  "debit-credit": 0.85,
  "printed-both-signs": 0.8,
  profile: 0.6,
  card: 0.5,
  majority: 0.4,
};

export interface RowSign {
  readonly row: number;
  readonly basis: SignBasis;
  readonly confidence: number;
  /** False — «знак не підтверджено». */
  readonly confirmed: boolean;
}

export interface SignReview {
  readonly rows: readonly RowSign[];
  /** The group «потребує перегляду»: rows with an unconfirmed sign, from 1. */
  readonly unconfirmed: readonly number[];
  /**
   * FR 6 «знак картки»: a credit card, most rows positive, and no confirmed sign (or, where the printed signs are all it
   * has, most positive rows unconfirmed) — or a credit card's positive printed balance the chain does not confirm
   * (Рішення власника (2026-11-20), п. 6); null otherwise.
   */
  readonly card: { readonly positive: number; readonly negative: number } | null;
}

export interface SignContext {
  readonly chainRows: ReadonlySet<number>;
  readonly totalsVerified: boolean;
  readonly equationVerified?: boolean;
  readonly startsAtZero?: boolean;
  /** The sign comes from the recipe's bank profile (IMP-06 FR 1 «знак»). */
  readonly profile?: boolean;
  /** The file or the account shows a card: a masked card in the preamble, or the account's kind. */
  readonly card: boolean;
  /** The account is a credit card (accounts' kind «credit-card», or a card in the file when the kind is not known). */
  readonly creditCard: boolean;
  /**
   * A credit card's positive printed balance that the balance chain does not confirm as debt (Рішення власника
   * (2026-11-20), п. 6): the chain and the totals, read in the debt basis, confirm no sign, and the batch gets «знак
   * картки» whatever the majority.
   */
  readonly debtUnconfirmed?: boolean;
  /** The chain confirmed the debt basis (`readCardDebt`): what the balance means is known, and the chain proves a sign. */
  readonly debtInverted?: boolean;
  /** A recipe chose the sign (IMP-06 FR 1 «знак»): the engine does not question it. */
  readonly signChosen?: boolean;
  /** Rows (from 1) whose direction word says what the printed sign says. */
  readonly wordRows?: ReadonlySet<number>;
}

const amountsOf = (statement: StatementEvents) =>
  statement.events.flatMap((e) => (e.legs.length > 0 ? [new Decimal(e.legs[0]!.amount)] : []));

export interface BalanceDoubt {
  /** The balance may be a debt or a running total: neither the chain nor the equation confirms a sign. */
  readonly balance: boolean;
  /** Such a running total starting from zero: the two printed signs confirm none either. */
  readonly fromZero: boolean;
}

/**
 * IMP-05@poc FR 5 (#2487): the amounts read as printed, nobody chose the sign, and the file does not show that the
 * balance is money — every amount is positive, or most are on a credit card or beside a balance that starts from zero.
 */
export function balanceDoubt(
  statement: StatementEvents,
  analysis: StatementAnalysis,
  context: Pick<SignContext, "creditCard" | "signChosen" | "startsAtZero" | "debtInverted">,
): BalanceDoubt {
  if (
    (analysis.sign?.chosen.value ?? "as-printed") !== "as-printed" ||
    context.signChosen ||
    context.debtInverted
  )
    return { balance: false, fromZero: false };
  const amounts = amountsOf(statement);
  const positive = amounts.filter((a) => a.isPositive() && !a.isZero()).length;
  const negative = amounts.filter((a) => a.isNegative() && !a.isZero()).length;
  const most = positive > negative;
  const fromZero = context.startsAtZero === true && most;
  return {
    balance: (positive > 0 && negative === 0) || (context.creditCard && most) || fromZero,
    fromZero,
  };
}

export function reviewSigns(
  statement: StatementEvents,
  analysis: StatementAnalysis,
  context: SignContext,
): SignReview {
  const mode = analysis.sign?.chosen.value ?? "as-printed";
  const bothSigns = analysis.sign?.evidence.some((e) => e.code === "negative-amounts") ?? false;
  const debt = context.debtUnconfirmed ?? false;
  const fallback: SignBasis = context.profile ? "profile" : context.card ? "card" : "majority";
  const amounts = amountsOf(statement);
  const doubt = balanceDoubt(statement, analysis, context);
  const positive = amounts.filter((a) => a.isPositive() && !a.isZero()).length;
  const negative = amounts.filter((a) => a.isNegative()).length;
  // FR 6: a credit card that prints most rows positive — the printed signs alone confirm none (a purchase is negative).
  const unbacked = mode === "as-printed" && !context.signChosen && context.creditCard && positive > negative;
  const rows = statement.events
    .filter((e) => e.legs.length > 0)
    .map((e): RowSign => {
      // A zero has no sign to question; a row its word agrees with is backed by the word.
      const zeroAmount = new Decimal(e.legs[0]!.amount).isZero();
      const printed = !(unbacked || doubt.fromZero) || context.wordRows?.has(e.row) === true || zeroAmount;
      const untied = doubt.balance && !zeroAmount;
      const unclear = e.flags.includes("sign-unclear");
      const basis: SignBasis =
        !debt && !untied && context.chainRows.has(e.row)
          ? "balance-chain"
          : !debt && (context.totalsVerified || (context.equationVerified && !untied))
            ? "totals"
            : unclear
              ? fallback
              : mode === "indicator"
                ? "direction-word"
                : mode === "debit-credit"
                  ? "debit-credit"
                  : mode === "as-printed" && bothSigns && printed
                    ? "printed-both-signs"
                    : fallback;
      return { row: e.row, basis, confidence: SIGN_CONFIDENCE[basis], confirmed: !WEAK.has(basis) };
    });
  // «Знак картки»: no row confirmed, or — where the printed signs back none — most positive rows left unconfirmed.
  const doubted = rows.filter((r, i) => !r.confirmed && amounts[i]!.greaterThan(0)).length;
  const card =
    debt ||
    (context.creditCard &&
      positive > negative &&
      (rows.every((r) => !r.confirmed) || (unbacked && doubted * 2 > positive)))
      ? { positive, negative }
      : null;
  return { rows, unconfirmed: rows.filter((r) => !r.confirmed).map((r) => r.row), card };
}
