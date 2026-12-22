import { Money } from "@willowsum/domain-kernel";
import {
  availableCredit,
  checkStatement,
  statementStatus,
  utilisationPercent,
  type CardStatement,
  type CardStatementInput,
  type StatementIssue,
  type StatementState,
} from "../../liabilities/index.ts";
import { countsInGroup, EARLIEST_DATE, maskedNumber } from "../domain/index.ts";
import type { AccountsDeps, StoredAccount } from "./accounts.ts";
import type { AccountsListTx } from "./summary.ts";

/**
 * «Кредитні картки» (FIN-14@accounts FR 4–6, FR 9–11): each card with its limit, utilisation and statement, and the
 * totals in the profile currency. Balances are the journal's up to today; the profile currency's values are
 * fx-rates' `total` at today's rate. A loan is never here (FR 4). Nothing here pays or offers anything (FR 7).
 */

export interface CardStatementView extends CardStatement {
  /** Everything put on the card after the statement date and up to the due date (and today). */
  readonly paid: Money;
  /** Of it, what the user paid: transfers from own accounts and one-sided payments; refunds and cashback are not. */
  readonly payments: Money;
  readonly state: StatementState;
  readonly minimumCovered: boolean;
}

export interface CreditCardView {
  readonly accountId: string;
  readonly name: string;
  readonly institution: { readonly name: string; readonly country: string } | null;
  readonly number: { readonly last4: string; readonly masked: string } | null;
  readonly source: "manual" | "import";
  readonly status: "active" | "closed";
  readonly hidden: boolean;
  /** Positive — owed to the bank; negative — the bank owes the holder. */
  readonly debt: Money;
  /** «Переплата» (FR 9); null without one. */
  readonly overpayment: Money | null;
  readonly creditLimit: Money | null;
  /** Every limit is typed by the user in this release (FR 5); null without one. */
  readonly limitSource: "manual" | null;
  readonly available: Money | null;
  /** In the card's currency (FR 10); null without a limit. */
  readonly utilisationPercent: number | null;
  readonly statement: CardStatementView | null;
}

export interface CreditCardsOverall {
  /** Owed to banks on these cards, an overpayment never lowering another card's debt; null — no rate at all. */
  readonly debt: Money | null;
  /** The limits of the cards in the utilisation, and their debt; null — none has a limit and a rate. */
  readonly limit: Money | null;
  readonly limitedDebt: Money | null;
  readonly utilisationPercent: number | null;
  /** «приблизно»: a rate older than 3 calendar days, or an amount without any rate left out. */
  readonly approximate: boolean;
  /** FR 6: cards left out of the utilisation — without a limit (or a limit of 0), or without any rate. */
  readonly excluded: { readonly withoutLimit: number; readonly unconverted: number };
}

export interface CreditCardsView {
  /** The profile currency. */
  readonly currency: string;
  /** The open cards of the «Кредитні» group (a closed or hidden one is left out, FR 11). */
  readonly overall: CreditCardsOverall;
  readonly cards: readonly CreditCardView[];
}

type CardsDeps = Pick<
  AccountsDeps,
  "ledger" | "liabilities" | "fx" | "today" | "reportingCurrency" | "cardRepayments"
>;

/** The journal's events that are not money put on a card: the balance given at the start or recounted. */
const NOT_PAYMENTS = ["opening-balance", "balance-adjustment"] as const;
/** The journal's transfers between own accounts, in one currency or two: money paid onto a card (FR 3). */
const TRANSFERS = ["transfer", "fx-transfer"] as const;

async function statementView(
  deps: CardsDeps,
  householdId: string,
  subaccount: { readonly id: string; readonly ledgerAccountId: string },
  statement: CardStatement,
  today: string,
): Promise<CardStatementView> {
  const period = {
    after: statement.statementDate,
    through: statement.dueDate < today ? statement.dueDate : today,
  };
  const paid = await deps.ledger.debitedBetween(
    householdId,
    subaccount.ledgerAccountId,
    period,
    NOT_PAYMENTS,
  );
  let payments = await deps.ledger.debitedBetween(
    householdId,
    subaccount.ledgerAccountId,
    period,
    NOT_PAYMENTS,
    TRANSFERS,
  );
  // A one-sided payment is a plain event of the journal: only the module that holds its mark can tell (FR 3).
  for (const source of deps.cardRepayments)
    payments = payments.plus(await source.oneSided(householdId, subaccount.id, paid.currency, period));
  return { ...statement, paid, payments, ...statementStatus(statement, paid, payments) };
}

export async function creditCards(
  deps: CardsDeps,
  tx: AccountsListTx,
  householdId: string,
  query: { readonly includeClosed: boolean },
): Promise<CreditCardsView> {
  const accounts = await tx.listAccounts(householdId, {
    includeClosed: query.includeClosed,
    kinds: ["credit-card"],
    after: null,
    limit: null,
  });
  const today = await deps.today(householdId);
  const ids = accounts.map((a) => a.id);
  const subs = ids.length === 0 ? [] : await tx.subaccountsOf(householdId, ids);
  const statements = ids.length === 0 ? new Map() : await deps.liabilities.latestStatements(householdId, ids);
  const cards: CreditCardView[] = [];
  const counted: { readonly account: StoredAccount; readonly card: CreditCardView }[] = [];
  for (const account of accounts) {
    // A card has one currency: its main one.
    const sub = subs.find((s) => s.accountId === account.id);
    if (!sub) throw new Error("account without a currency");
    // A card is a liability of the journal: its balance is positive while money is owed (credits minus debits).
    const debt = await deps.ledger.balanceAt(householdId, sub.ledgerAccountId, today);
    const limit = (await deps.liabilities.forAccount(householdId, account.id))?.creditLimit ?? null;
    const statement = statements.get(account.id);
    const card: CreditCardView = {
      accountId: account.id,
      name: account.name,
      institution:
        account.institutionName !== null && account.institutionCountry !== null
          ? { name: account.institutionName, country: account.institutionCountry }
          : null,
      number:
        account.numberLast4 !== null
          ? { last4: account.numberLast4, masked: maskedNumber(account.numberLast4) }
          : null,
      source: account.source,
      status: account.status,
      hidden: account.hidden,
      debt,
      overpayment: debt.isNegative() ? debt.negated() : null,
      creditLimit: limit,
      limitSource: limit === null ? null : "manual",
      available: limit === null ? null : availableCredit(limit, debt),
      utilisationPercent: utilisationPercent(debt, limit),
      statement: statement ? await statementView(deps, householdId, sub, statement, today) : null,
    };
    cards.push(card);
    if (countsInGroup(account)) counted.push({ account, card });
  }
  return { currency: deps.reportingCurrency, overall: await totalsOf(deps, counted, today), cards };
}

async function totalsOf(
  deps: CardsDeps,
  counted: readonly { readonly card: CreditCardView }[],
  today: string,
): Promise<CreditCardsOverall> {
  const owed = (c: CreditCardView) => (c.debt.isNegative() ? Money.zero(c.debt.currency) : c.debt);
  const limited = counted.filter((c) => c.card.utilisationPercent !== null).map((c) => c.card);
  const report = (amounts: readonly Money[]) =>
    deps.fx.total(
      amounts.map((amount) => ({ amount, date: null })),
      deps.reportingCurrency,
      { today },
    );
  const [all, debts, limits] = await Promise.all([
    report(counted.map((c) => owed(c.card))),
    report(limited.map(owed)),
    report(limited.map((c) => c.creditLimit!)),
  ]);
  // A card without a rate is missing from both sums alike (one currency), so the percent stays of the same cards.
  const unconverted = limits.unavailableCount;
  const rated = limited.length > unconverted;
  return {
    debt: all.total,
    limit: rated ? limits.total : null,
    limitedDebt: rated ? debts.total : null,
    utilisationPercent:
      rated && limits.total && debts.total ? utilisationPercent(debts.total, limits.total) : null,
    approximate: all.approximate || limits.approximate,
    excluded: { withoutLimit: counted.length - limited.length, unconverted },
  };
}

export type SaveStatementResult =
  | { readonly kind: "saved"; readonly statement: CardStatementView }
  | { readonly kind: "not-found" }
  | { readonly kind: "closed" }
  | { readonly kind: "not-ready" }
  | {
      readonly kind: "invalid";
      readonly issues: readonly (
        StatementIssue | { readonly field: "accountId"; readonly issue: "not_credit_card" }
      )[];
    };

/** «Виписка» typed by the user (FR 3): for an open credit card of the space, in the card's currency. */
export async function saveCardStatement(
  deps: CardsDeps,
  account: StoredAccount | null,
  subaccount:
    { readonly id: string; readonly currency: string; readonly ledgerAccountId: string } | undefined,
  actor: { readonly householdId: string; readonly accountId: string },
  input: CardStatementInput,
): Promise<SaveStatementResult> {
  if (!account) return { kind: "not-found" };
  if (account.kind !== "credit-card")
    return { kind: "invalid", issues: [{ field: "accountId", issue: "not_credit_card" }] };
  if (account.status === "closed") return { kind: "closed" };
  if (!subaccount) throw new Error("account without a currency");
  const today = await deps.today(actor.householdId);
  const checked = checkStatement(input, {
    currency: subaccount.currency,
    today,
    earliest: EARLIEST_DATE,
  });
  if ("issues" in checked) return { kind: "invalid", issues: checked.issues };
  const recorded = await deps.liabilities.recordStatement(actor.householdId, {
    actorAccountId: actor.accountId,
    accountId: account.id,
    statement: checked.statement,
  });
  // The card's liability follows its creation by a hand-off (ARC-04): not there yet — try again.
  if (recorded.kind === "not-found") return { kind: "not-ready" };
  return {
    kind: "saved",
    statement: await statementView(deps, actor.householdId, subaccount, recorded.statement, today),
  };
}
