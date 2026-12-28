import type { Money } from "@willowsum/domain-kernel";
import type { TransferSide } from "./matching.ts";

/**
 * IMP-03@PoC FR 14, FR 15, FR 22 — the one-sided transfer («односторонній переказ»), pure: a free transaction whose other
 * side is on an account outside Willowsum. The system only flags one (it still counts as usual, FR 14); «Це переказ»
 * (FR 22) takes it out of income and expenses and «Це не переказ» drops the flag for good — both are the transactions
 * module's. Here: which free transactions get the flag.
 *
 * - IMP-03@main-flows FR 3, AC4: a row the user's table marked as a transfer — no words needed — and no pair within 4 days.
 * - FR 14, AC9: the text says «переказ» and points to an own account, and no pair came within 4 days.
 * - FR 15, AC10: a positive line of a credit card that reads as its repayment («Payment received — thank you»,
 *   «Zahlungseingang», …) — flagged at once with the evidence «платіж на картку»; a refund, cashback, interest, a bonus,
 *   a reversal or a statement credit is no such payment.
 *
 * A side of an open proposal is never flagged (its pair may be waiting for «Підтвердити»), nor one flagged, marked or
 * dismissed before (the transactions module leaves those out of `singles`).
 */

/** FR 14: no pair within this many days — then the flag. */
export const ONE_SIDED_AFTER_DAYS = 4;

/** Why a transaction is flagged (the evidence shown on «Односторонні»). */
export type OneSidedEvidence =
  | "transfer-words"
  | "own-account-words"
  | "card-payment"
  | "own-account-number"
  /** IMP-03@main-flows FR 3 (G6 part 3): the user's own table marked the row as a transfer. */
  | "table-transfer";

/**
 * IMP-03@PoC FR 15 (exception), AC15: an account of the space as its number is known: the IBAN or number in full
 * (`full`, opened by the accounts module; null — none kept) and its last 4 characters.
 */
export interface OwnAccountNumber {
  readonly accountId: string;
  readonly last4: string | null;
  readonly full: string | null;
}

const compact = (text: string) => text.replace(/[\s-]+/g, "").toUpperCase();
/**
 * The whole own number in a text, its characters split by spaces or hyphens at most — never a part of a longer run of
 * digits (another bank's IBAN or a reference that only contains the own number).
 */
const wholeNumber = (full: string) =>
  new RegExp(
    `(?<![0-9])${[...full].map((c) => c.replace(/[^A-Z0-9]/g, "\\$&")).join("[\\s-]*")}(?![0-9])`,
    "i",
  );

/**
 * FR 15 (owner decision 2026-11-30, item 8 (б)): whether the line names the FULL IBAN or number of an account of the
 * space other than `accountId` — the card's own. A full number needs 15 characters or more to count. A match on the
 * last 4 characters (a mask «****1234», «…1234») proves nothing — another bank's account may end the same — so it never
 * makes a transfer; the line is only flagged for review (the card payment's own flag, `oneSidedEvidence`).
 */
export function namesOwnAccount(
  text: string,
  accountId: string,
  numbers: readonly OwnAccountNumber[],
): boolean {
  return numbers.some((n) => {
    if (n.accountId === accountId) return false;
    const full = n.full === null ? "" : compact(n.full);
    return full.length >= 15 && wholeNumber(full).test(text);
  });
}

/**
 * IMP-03@PoC FR 15, AC15: the key of a line of an import batch — card account, date and amount, never the text (the
 * books keep it masked and joined with the bank's own copy, so it cannot be compared). An apply hands over the keys of
 * the lines whose ORIGINAL text named a full own number (`ownSources`).
 */
export function lineKey(line: {
  readonly importBatchId?: string | null | undefined;
  readonly accountId: string;
  readonly date: string;
  readonly amount: Money;
}): string {
  return JSON.stringify([
    (line.importBatchId ?? "").toLowerCase(),
    line.accountId.toLowerCase(),
    line.date,
    line.amount.toDecimalString(),
  ]);
}

/** A free transaction as the transactions module gives it for the check. */
export interface SingleTransaction extends TransferSide {
  readonly counterparty: string | null;
  readonly description: string | null;
  /** IMP-03@main-flows FR 3 (0026_table_transfer.sql): the user's table marked it as a transfer; absent — not. */
  readonly tableTransfer?: true;
}

/** The text compared: lower case, every dash a hyphen, runs of spaces one space. */
export function normalized(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‐-―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Marker words of a transfer (FR 4). The release's list for the languages of its synthetic and test statements; the
 * full list of FR 4 (37 languages) is the scoring's later part — this one only grows.
 */
export const TRANSFER_WORDS: readonly string[] = [
  "переказ",
  "перевод",
  "transfer",
  "überweisung",
  "umbuchung",
  "przelew",
  "virement",
  "bonifico",
  "transferencia",
  "transferência",
  "převod",
];

/** Marker words of an own account (FR 4). */
export const OWN_ACCOUNT_WORDS: readonly string[] = [
  "власний рахунок",
  "власного рахунку",
  "свій рахунок",
  "між своїми рахунками",
  "own account",
  "between own accounts",
  "eigenes konto",
  "własne konto",
  "compte propre",
  "cuenta propia",
  "conta própria",
];

/** FR 15: a credit card's line that reads as its repayment. */
export const CARD_PAYMENT_WORDS: readonly string[] = [
  "payment received",
  "payment - thank you",
  "payment thank you",
  "autopay",
  "automatic payment",
  "online payment",
  "автоплатіж",
  "онлайн-платіж",
  "погашення кредиту",
  "погашення заборгованості",
  "pagamento de fatura",
  "zahlungseingang",
];

/** FR 15: never a card payment, whatever else the line says. */
export const NOT_CARD_PAYMENT_WORDS: readonly string[] = [
  "refund",
  "cashback",
  "cash back",
  "interest",
  "bonus",
  "reversal",
  "statement credit",
  "повернення",
  "кешбек",
  "відсотк",
  "бонус",
  "сторно",
  "erstattung",
  "gutschrift",
  "zinsen",
  "estorno",
];

const has = (text: string, words: readonly string[]) => words.some((w) => text.includes(w));

const textOf = (t: SingleTransaction) => normalized(`${t.counterparty ?? ""} ${t.description ?? ""}`);

/** The ISO date `days` before `date` (calendar days, no time zone). */
export function daysBefore(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);
}

/** FR 15: a positive line whose text is a card's repayment, on whatever account. */
export function readsAsCardPayment(t: SingleTransaction): boolean {
  if (t.amount.isNegative() || t.amount.isZero()) return false;
  const text = textOf(t);
  return has(text, CARD_PAYMENT_WORDS) && !has(text, NOT_CARD_PAYMENT_WORDS);
}

/** FR 15: a positive line of a credit card that reads as its repayment. */
export function isCardPayment(t: SingleTransaction, cards: ReadonlySet<string>): boolean {
  return cards.has(t.accountId) && readsAsCardPayment(t);
}

/** The fragments the store filters the free singles by, one list per part of the rule `oneSidedEvidence`. */
export interface OneSidedMarkers {
  readonly transfer: readonly string[];
  readonly ownAccount: readonly string[];
  readonly cardPayment: readonly string[];
}

/** The longest piece of each word without a space or a dash: in a text as typed whenever the word is in the `normalized` one. */
const fragments = (words: readonly string[]): readonly string[] => [
  ...new Set(
    words.map((word) =>
      normalized(word)
        .split(/[ -]/)
        .reduce((longest, part) => (part.length > longest.length ? part : longest)),
    ),
  ),
];

/**
 * NFR-04@accounts FR 1: what the store may filter the free singles by, in the shape of `oneSidedEvidence` and never
 * narrower — a positive line with a card payment's fragment, or a line with both a transfer's and an own account's
 * (a row the user's table marked is kept without words).
 */
export const ONE_SIDED_MARKERS: OneSidedMarkers = {
  transfer: fragments(TRANSFER_WORDS),
  ownAccount: fragments(OWN_ACCOUNT_WORDS),
  cardPayment: fragments(CARD_PAYMENT_WORDS),
};

/**
 * The evidence of a one-sided transfer, or null when `t` gets no flag now. `today` is the space's date (an injected
 * clock); `proposed` — the sides of the open proposals.
 */
export function oneSidedEvidence(
  t: SingleTransaction,
  context: {
    readonly today: string;
    readonly cards: ReadonlySet<string>;
    readonly proposed: ReadonlySet<string>;
    /** FR 15, AC15: the accounts of the space with their numbers; absent — the source is never known. */
    readonly numbers?: readonly OwnAccountNumber[];
    /**
     * FR 15, AC15: `lineKey`s of the lines of the batch just applied whose original text named a full own number — the
     * books keep the text masked, so only the apply can tell (before the mask).
     */
    readonly ownSources?: ReadonlySet<string>;
  },
): readonly OneSidedEvidence[] | null {
  if (t.amount.isZero() || context.proposed.has(t.transactionId)) return null;
  if (isCardPayment(t, context.cards))
    return context.ownSources?.has(lineKey(t)) === true ||
      (context.numbers &&
        namesOwnAccount(`${t.counterparty ?? ""} ${t.description ?? ""}`, t.accountId, context.numbers))
      ? ["card-payment", "own-account-number"]
      : ["card-payment"];
  // IMP-03@main-flows FR 3 (G6 part 3): a row the user's table marked as a transfer needs no words — the mark says it.
  if (t.tableTransfer === true)
    return t.date > daysBefore(context.today, ONE_SIDED_AFTER_DAYS) ? null : ["table-transfer"];
  const text = textOf(t);
  if (!has(text, TRANSFER_WORDS) || !has(text, OWN_ACCOUNT_WORDS)) return null;
  // FR 14: «без пари протягом 4 днів» — dated at least 4 days before today.
  if (t.date > daysBefore(context.today, ONE_SIDED_AFTER_DAYS)) return null;
  return ["transfer-words", "own-account-words"];
}

/** The transactions of `singles` to flag now, with their evidence. */
export function oneSidedToFlag(
  singles: readonly SingleTransaction[],
  context: Parameters<typeof oneSidedEvidence>[1],
): {
  readonly transactionId: string;
  readonly evidence: readonly OneSidedEvidence[];
  /** FR 15, AC15: the source is a known own account — a transfer at once («Це переказ» by the system). */
  readonly mark?: true;
}[] {
  return singles.flatMap((t) => {
    const evidence = oneSidedEvidence(t, context);
    return evidence
      ? [
          {
            transactionId: t.transactionId,
            evidence,
            ...(evidence.includes("own-account-number") ? { mark: true as const } : {}),
          },
        ]
      : [];
  });
}
