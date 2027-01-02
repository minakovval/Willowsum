import { isCalendarDate, isCurrencyAcceptedOn, Money } from "@willowsum/domain-kernel";
import {
  balanceUpdatePlan,
  closingDateIssue,
  shownBalance,
  statementPlan,
  typedBalance,
  type AdjustmentPlan,
  type FieldIssue,
  type LiveAdjustment,
} from "../domain/index.ts";
import type { AccountsDeps, AccountsTx, Caller, StoredAccount, StoredSubaccount } from "./accounts.ts";
import { adjustmentOf, liveAdjustment, type AdjustmentView } from "./adjustments.ts";
import {
  applyMoves,
  type HandOffMove,
  type HandOffStatus,
  type ManageActor,
  type ManagedHandOff,
} from "./hand-off.ts";

/**
 * Managing an account (FIN-12@PoC FR 7–9, FR 14, FR 15; FIN-04@PoC FR 10, FR 11; wave 2 row 13): closing with the
 * balance moved to another account or written off, reopening, «Оновити залишок» and deleting its adjustment, and the
 * recount of a temporary adjustment by a statement. Each runs in the accounts transaction with the account's row
 * locked (two requests on one account run one after the other):
 *
 * 1. the journal moves of the account's earlier changes not handed over yet are finished first (ARC-04, #252 item 3),
 *    so the balance read next is the one those changes left;
 * 2. the request is checked against the account as it is — nothing is written for a refusal;
 * 3. the money to move is planned (a transfer, or the adjustment posted, corrected or reversed) and the account's state
 *    changes (closing, reopening) in this transaction;
 * 4. the hand-off job, in the same transaction (ARC-04 FR 2, hand-off.ts `managed`): once it has committed, the moves
 *    go to the journal by keys of this change, each in one ledger transaction (FIN-04 FR 2), then the audit entries —
 *    right away from the route, and from the worker if that fails.
 *
 * So a failure before the commit leaves nothing in the journal or the audit log, and a failure after it leaves the
 * change made, finished by the worker without moving anything twice (#210, #224 security review).
 *
 * The adjustment of «Оновити залишок» is a ledger event `balance-adjustment` of the subaccount against «Коригування»
 * (FIN-04 FR 7, FR 11): no income or spending. Its record is the journal itself — at most one is in effect per
 * subaccount (FIN-12 FR 14), found with `liveEntries`; a change is a correction (reversal and a new entry) and a
 * deletion its reversal, so the journal is only appended to (FIN-04 FR 5).
 */

export type ManageRefusal =
  | { readonly kind: "not-found" }
  | { readonly kind: "closed" }
  | { readonly kind: "not-closed" }
  | { readonly kind: "invalid"; readonly issues: readonly FieldIssue[] }
  | { readonly kind: "activity-after-close" }
  | { readonly kind: "balance-not-zero" }
  | { readonly kind: "postings-pending" };

export interface CurrencyBalance {
  readonly currency: string;
  readonly balance: Money;
}

const shownOn = async (
  deps: Pick<AccountsDeps, "ledger">,
  householdId: string,
  account: StoredAccount,
  s: StoredSubaccount,
  date: string,
) => shownBalance(account.kind, await deps.ledger.balanceAt(householdId, s.ledgerAccountId, date));

/**
 * FIN-01@PoC FR 26: the balance shown on `date` and the journal's. A loan's debt holds the interest calculated on its
 * payments that the journal lacks (`LoanInterest`, as «Рахунки» shows it); for any other account, or without the port,
 * both are the journal's.
 */
async function balancesOn(
  deps: Pick<AccountsDeps, "ledger" | "loanInterest">,
  householdId: string,
  account: StoredAccount,
  s: StoredSubaccount,
  date: string,
): Promise<{ readonly shown: Money; readonly journal: Money }> {
  const natural = await deps.ledger.balanceAt(householdId, s.ledgerAccountId, date);
  const interest =
    account.kind === "loan" && deps.loanInterest
      ? (await deps.loanInterest.carried(householdId, date)).get(s.ledgerAccountId)
      : undefined;
  return {
    shown: shownBalance(account.kind, interest ? natural.plus(interest) : natural),
    journal: shownBalance(account.kind, natural),
  };
}

/** An adjustment plan as a move of the hand-off (none: no move). */
function adjustMove(
  subaccount: StoredSubaccount,
  plan: AdjustmentPlan,
  date: string,
  before: LiveAdjustment | null,
): HandOffMove | null {
  if (plan.kind === "none") return null;
  return {
    op: "adjust",
    subaccountId: subaccount.id,
    currency: subaccount.currency,
    ledgerAccountId: subaccount.ledgerAccountId,
    date,
    plan:
      plan.kind === "reverse"
        ? { kind: "reverse", entryId: plan.entryId }
        : plan.kind === "post"
          ? { kind: "post", amount: plan.amount.toDecimalString() }
          : { kind: "correct", entryId: plan.entryId, amount: plan.amount.toDecimalString() },
    before: before && {
      entryId: before.entryId,
      amount: before.amount.toDecimalString(),
      date: before.date,
    },
  };
}

/** The managing hand-off of one change (a new `changeId`), enqueued in this transaction. */
async function handOver(
  deps: Pick<AccountsDeps, "newId">,
  tx: AccountsTx,
  householdId: string,
  change: Omit<ManagedHandOff, "kind" | "changeId">,
): Promise<ManagedHandOff> {
  const handOff: ManagedHandOff = { kind: "managed", changeId: deps.newId(), ...change };
  await tx.enqueueHandOff(householdId, handOff, handOff.changeId);
  return handOff;
}

/**
 * Finishes the journal moves of the account's managing changes not handed over yet (their row is locked by the
 * caller): a change planned next reads the balance they left, so it never moves the same money again.
 */
export async function finishPending(
  deps: Pick<AccountsDeps, "ledger">,
  tx: AccountsTx,
  householdId: string,
  accountId: string,
): Promise<void> {
  for (const pending of await tx.pendingManaged(householdId, accountId))
    await applyMoves(deps.ledger, householdId, pending);
}

/**
 * FIN-01@PoC EC4, FIN-12@PoC FR 7 (code review finding 3, 2026-11-16): another module's change of the account's money
 * that is saved but not in the journal yet (a transaction whose hand-off is still in the transactions queue, ARC-04)
 * is finished by that module first (`PendingPostings`, its port — never its tables), so the movements after the
 * closing date and the balance on it are read as they will be. One that cannot finish now refuses the closing.
 * The route calls it before it opens the accounts transaction: the other module's hand-off reads accounts' directory on
 * this module's own pool, so running it while a connection (and the row lock) is held wedges the pool once as many
 * closings run at once as it has connections.
 */
export async function settlePending(
  deps: Pick<AccountsDeps, "pendingPostings">,
  householdId: string,
  accountId: string,
): Promise<ManageRefusal | Settled> {
  const ids: (readonly string[])[] = [];
  for (const module of deps.pendingPostings) {
    const done = await module.settle(householdId, accountId);
    if (done === null) return { kind: "postings-pending" };
    ids.push(done);
  }
  return { kind: "settled", ids };
}

/** What `settlePending` finished, per module of `deps.pendingPostings` in their order. */
export interface Settled {
  readonly kind: "settled";
  readonly ids: readonly (readonly string[])[];
}

/**
 * Row 198 (#409 items 1 and 4): under the account's lock, which the other modules' writes take too, none of them has
 * committed a change since `settled` was read — else the balance read next would miss it, and the change is refused
 * (`postings-pending`; the route settles again and tries once more).
 */
export async function nothingSince(
  deps: Pick<AccountsDeps, "pendingPostings">,
  householdId: string,
  accountId: string,
  settled: Settled,
): Promise<boolean> {
  for (const [i, module] of deps.pendingPostings.entries())
    if (await module.unsettled(householdId, accountId, settled.ids[i] ?? [])) return false;
  return true;
}

/** The account's row, locked until the transaction ends; a refusal when it is not there or not active. */
async function activeAccount(
  tx: AccountsTx,
  householdId: string,
  accountId: string,
): Promise<StoredAccount | ManageRefusal> {
  const account = await tx.lockAccount(householdId, accountId);
  if (!account) return { kind: "not-found" };
  if (account.status === "closed") return { kind: "closed" };
  return account;
}

/**
 * The active account's row, locked (with the account's money lock, `lockAccounts`), with its earlier changes' journal
 * moves finished; with `settled`, also the other modules' changes saved since refuse it (a balance read next counts
 * every saved transaction).
 */
async function managedAccount(
  deps: Pick<AccountsDeps, "ledger" | "pendingPostings">,
  tx: AccountsTx,
  householdId: string,
  accountId: string,
  settled: Settled | null = null,
): Promise<StoredAccount | ManageRefusal> {
  const account = await activeAccount(tx, householdId, accountId);
  if (refused(account)) return account;
  if (settled && !(await nothingSince(deps, householdId, accountId, settled)))
    return { kind: "postings-pending" };
  // FIN-12 FR 12: a merge not handed over yet has not moved all the money — a closing would read the old balance.
  if (await tx.mergePending(householdId, accountId)) return { kind: "postings-pending" };
  await finishPending(deps, tx, householdId, accountId);
  return account;
}

const refused = (a: StoredAccount | ManageRefusal): a is ManageRefusal => !("id" in a);

/** The closing dialog (FIN-12 FR 7, AC4): the balance on the closing date per currency, and whether it is zero. */
export async function closingPreview(
  deps: Pick<AccountsDeps, "ledger" | "today" | "loanInterest">,
  tx: AccountsTx,
  householdId: string,
  accountId: string,
  closedOn: string,
): Promise<ManageRefusal | { readonly kind: "preview"; readonly currencies: readonly CurrencyBalance[] }> {
  // A read: no row lock (#228). The same refusals as the closing itself, so the dialog never offers a date that the
  // closing would refuse with 409 (a movement after it).
  const account = await tx.account(householdId, accountId);
  if (!account) return { kind: "not-found" };
  if (account.status === "closed") return { kind: "closed" };
  const issue = closingDateIssue(closedOn, account.openedOn, await deps.today(householdId));
  if (issue) return { kind: "invalid", issues: [{ field: "closedOn", issue }] };
  const currencies = [];
  for (const s of await tx.subaccounts(householdId, accountId)) {
    const latest = await deps.ledger.latestOperationDate(householdId, s.ledgerAccountId);
    if (latest !== null && latest > closedOn) return { kind: "activity-after-close" };
  }
  for (const s of await tx.subaccounts(householdId, accountId))
    currencies.push({
      currency: s.currency,
      balance: (await balancesOn(deps, householdId, account, s, closedOn)).shown,
    });
  return { kind: "preview", currencies };
}

export type Settlement =
  { readonly kind: "transfer"; readonly toAccountId: string } | { readonly kind: "adjustment" };

/**
 * Closing an account (FIN-12 FR 7, FR 8, AC3, AC4): only with a zero balance on the closing date. A balance that is
 * not zero needs the user's choice: «Перенести на інший рахунок» — a transfer of each currency's balance to another
 * active account of the space with that currency (a debt is paid from it), or «Списати коригуванням» — the adjustment
 * brought to zero, dated the closing date. Movements after the closing date refuse that date. Nothing is deleted.
 */
export async function closeAccount(
  deps: AccountsDeps,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  input: { readonly closedOn: string; readonly settlement: Settlement | null },
  settled: Settled,
): Promise<ManageRefusal | { readonly kind: "account-closed"; readonly handOff: ManagedHandOff }> {
  const { householdId } = caller;
  // Ids as PostgreSQL writes them (lower case): a request may spell a uuid in either case.
  const target = input.settlement?.kind === "transfer" ? input.settlement.toAccountId.toLowerCase() : null;
  const self = accountId.toLowerCase();
  // Both rows locked in the order of their ids, so two closings that transfer to each other cannot deadlock.
  if (target !== null && target !== self && target < self) await tx.lockAccount(householdId, target);
  const account = await managedAccount(deps, tx, householdId, accountId, settled);
  if (refused(account)) return account;
  const today = await deps.today(householdId);
  const issue = closingDateIssue(input.closedOn, account.openedOn, today);
  if (issue) return { kind: "invalid", issues: [{ field: "closedOn", issue }] };

  const subaccounts = await tx.subaccounts(householdId, accountId);
  const owed: {
    readonly subaccount: StoredSubaccount;
    readonly balance: Money;
    readonly journal: Money;
  }[] = [];
  // FIN-01 FR 26: a loan whose debt with the calculated interest is zero while its journal is not (the interest the
  // journal lacks) — closed with no choice; the interest is put into the journal so nothing is left in it.
  const interestOnly: { readonly subaccount: StoredSubaccount; readonly journal: Money }[] = [];
  for (const s of subaccounts) {
    // FIN-01 EC4: «Після дати закриття є транзакції» — any entry after the date, even one that nets to zero.
    const latest = await deps.ledger.latestOperationDate(householdId, s.ledgerAccountId);
    if (latest !== null && latest > input.closedOn) return { kind: "activity-after-close" };
    const { shown, journal } = await balancesOn(deps, householdId, account, s, input.closedOn);
    if (!shown.isZero()) owed.push({ subaccount: s, balance: shown, journal });
    else if (!journal.isZero()) interestOnly.push({ subaccount: s, journal });
  }
  if (owed.length > 0 && !input.settlement) return { kind: "balance-not-zero" };

  const moves: HandOffMove[] = [];
  // The account the balance goes to as stored (lower case), for the audit entry, not as the request spelled it.
  let settlement: Settlement | null = input.settlement;
  if (owed.length > 0 && input.settlement?.kind === "transfer") {
    const issueOf = (issue: string): ManageRefusal => ({
      kind: "invalid",
      issues: [{ field: "settlement.toAccountId", issue }],
    });
    if (target === self) return issueOf("same_account");
    const other = await tx.lockAccount(householdId, input.settlement.toAccountId);
    if (!other) return issueOf("not_found");
    if (other.status === "closed") return issueOf("closed");
    if (other.openedOn > input.closedOn) return issueOf("opened_later");
    settlement = { kind: "transfer", toAccountId: other.id };
    const theirs = await tx.subaccounts(householdId, other.id);
    for (const o of owed) {
      const into = theirs.find((t) => t.currency === o.subaccount.currency);
      if (!into) return issueOf("currency_missing");
      // FIN-01 FR 26: the loan's calculated interest goes into its journal first (an adjustment dated the closing
      // date), so the transfer of the whole debt shown leaves the journal at zero.
      if (!o.balance.minus(o.journal).isZero()) {
        const before = await liveAdjustment(deps, householdId, o.subaccount);
        const move = adjustMove(
          o.subaccount,
          balanceUpdatePlan(o.journal, o.balance, before),
          input.closedOn,
          before,
        );
        if (move) moves.push(move);
      }
      // A positive balance leaves this account; a negative one (a debt, an overdraft) is paid from the other.
      const [from, to] = o.balance.isNegative()
        ? [into.ledgerAccountId, o.subaccount.ledgerAccountId]
        : [o.subaccount.ledgerAccountId, into.ledgerAccountId];
      moves.push({
        op: "transfer",
        subaccountId: o.subaccount.id,
        currency: o.subaccount.currency,
        toAccountId: other.id,
        from,
        to,
        balance: o.balance.toDecimalString(),
        date: input.closedOn,
      });
    }
  } else if (owed.length > 0) {
    // The journal is brought to zero: for a loan that writes off its calculated interest too (FIN-01 FR 26).
    for (const { subaccount, journal } of owed) {
      const before = await liveAdjustment(deps, householdId, subaccount);
      const plan = balanceUpdatePlan(journal, Money.zero(subaccount.currency), before);
      const move = adjustMove(subaccount, plan, input.closedOn, before);
      if (move) moves.push(move);
    }
  }
  for (const { subaccount, journal } of interestOnly) {
    const before = await liveAdjustment(deps, householdId, subaccount);
    const move = adjustMove(
      subaccount,
      balanceUpdatePlan(journal, Money.zero(subaccount.currency), before),
      input.closedOn,
      before,
    );
    if (move) moves.push(move);
  }

  await tx.setStatus(householdId, accountId, "closed", input.closedOn);
  const status: HandOffStatus = {
    before: { status: account.status, closedOn: account.closedOn },
    after: { status: "closed", closedOn: input.closedOn },
    settlement:
      owed.length > 0 && settlement
        ? {
            ...settlement,
            amounts: owed.map((o) => ({
              currency: o.subaccount.currency,
              balance: o.balance.toDecimalString(),
            })),
          }
        : null,
  };
  const handOff = await handOver(deps, tx, householdId, {
    accountId,
    actor: actorOf(caller),
    channel: "web",
    moves,
    status,
  });
  return { kind: "account-closed", handOff };
}

/**
 * «Відкрити знову» (FIN-12 FR 9): a closed account is active again; its history is as it was. On purpose it does not
 * finish the journal moves of earlier changes not handed over yet (`finishPending`, #263 item 5): it moves no money and
 * reads no balance, so nothing is planned on a journal that lacks them; the next change of its money finishes them first.
 */
export async function reopenAccount(
  deps: Pick<AccountsDeps, "newId">,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
): Promise<ManageRefusal | { readonly kind: "reopened"; readonly handOff: ManagedHandOff }> {
  const account = await tx.lockAccount(caller.householdId, accountId);
  if (!account) return { kind: "not-found" };
  if (account.status !== "closed") return { kind: "not-closed" };
  // FIN-12 FR 12: an account merged into another stays closed; with the constraint left for a later release, the application keeps it.
  if (account.mergedInto) return { kind: "closed" };
  await tx.setStatus(caller.householdId, accountId, "active", null);
  const handOff = await handOver(deps, tx, caller.householdId, {
    accountId,
    actor: actorOf(caller),
    channel: "web",
    moves: [],
    status: {
      before: { status: account.status, closedOn: account.closedOn },
      after: { status: "active", closedOn: null },
      settlement: null,
    },
  });
  return { kind: "reopened", handOff };
}

const actorOf = (caller: Caller): ManageActor => ({ kind: "user", id: caller.accountId });
const permanent = (account: StoredAccount) => account.source === "manual";
const view = (account: StoredAccount, a: LiveAdjustment | null): AdjustmentView | null =>
  a && { ...a, permanent: permanent(account) };

/** A currency's adjustment in effect and balance today, as the journal has them now (after the hand-off). */
export async function balanceNow(
  deps: Pick<AccountsDeps, "ledger" | "today" | "loanInterest">,
  tx: AccountsTx,
  householdId: string,
  accountId: string,
  currency: string,
): Promise<{ readonly adjustment: AdjustmentView | null; readonly balance: Money } | null> {
  const account = await tx.account(householdId, accountId);
  const subaccount = (await tx.subaccounts(householdId, accountId)).find((s) => s.currency === currency);
  if (!account || !subaccount) return null;
  return {
    adjustment: view(account, await liveAdjustment(deps, householdId, subaccount)),
    balance: (await balancesOn(deps, householdId, account, subaccount, await deps.today(householdId))).shown,
  };
}

/**
 * «Оновити залишок» (FIN-12 FR 14, AC13, AC14, AC16; FIN-04 FR 10, FR 11, AC5): the balance entered for one currency
 * of the account, dated today. The adjustment is the difference — or its change, when the currency has one already.
 * `balance` is the balance once the hand-off is done: the one entered.
 */
export async function updateBalance(
  deps: AccountsDeps,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  input: { readonly amount: string; readonly currency: string },
  settled: Settled,
): Promise<
  | ManageRefusal
  | {
      readonly kind: "updated";
      readonly changed: boolean;
      readonly handOff: ManagedHandOff | null;
      readonly adjustment: AdjustmentView | null;
      readonly balance: Money;
    }
> {
  const { householdId } = caller;
  const account = await managedAccount(deps, tx, householdId, accountId, settled);
  if (refused(account)) return account;
  const subaccount = (await tx.subaccounts(householdId, accountId)).find(
    (s) => s.currency === input.currency,
  );
  if (!subaccount) return { kind: "invalid", issues: [{ field: "balance.currency", issue: "invalid" }] };
  const target = typedBalance(account.kind, input.amount, input.currency);
  if (!target) return { kind: "invalid", issues: [{ field: "balance.amount", issue: "invalid" }] };
  const today = await deps.today(householdId);
  // Owner decision 2026-12-04 («1а»): the balance is dated today, and HRK is only for dates before 2023-01-01.
  if (!isCurrencyAcceptedOn(input.currency, today))
    return { kind: "invalid", issues: [{ field: "balance.currency", issue: "invalid" }] };
  // FIN-01 FR 26: a loan's balance is shown with its calculated interest, and «різниця» is against it. The adjustment,
  // dated today, puts the real debt in the journal: interest of payments up to today is no longer added after it, so
  // the adjustment is the difference against the journal — the interest is neither lost nor counted twice.
  const { shown: current, journal } = await balancesOn(deps, householdId, account, subaccount, today);
  // IMP-17 FR 4: «Оновити залишок» is the user's own answer to the difference a statement left: the card's flag goes.
  if (subaccount.statementBalance) await tx.setStatementBalance(householdId, subaccount.id, null);
  const before = await liveAdjustment(deps, householdId, subaccount);
  let plan: AdjustmentPlan = target.minus(current).isZero()
    ? { kind: "none" }
    : balanceUpdatePlan(journal, target, before);
  // The journal already holds the balance entered but the debt shows interest on top: the adjustment in effect is
  // dated today (the same amount), so that interest is in it.
  if (plan.kind === "none" && !target.minus(current).isZero() && before)
    plan = { kind: "correct", entryId: before.entryId, amount: before.amount };
  const move = adjustMove(subaccount, plan, today, before);
  if (!move)
    return {
      kind: "updated",
      changed: false,
      handOff: null,
      adjustment: view(account, before),
      balance: current,
    };
  const handOff = await handOver(deps, tx, householdId, {
    accountId,
    actor: actorOf(caller),
    channel: "web",
    moves: [move],
    status: null,
  });
  return { kind: "updated", changed: true, handOff, adjustment: null, balance: target };
}

export interface SaidEarlier {
  /** The space's «today» then. */
  readonly day: string;
  /** The account's operations in the currency then, a decimal string. */
  readonly operations: string;
  /** The marks (`balanceStateOf`) under which nothing newer has been said about the balance. */
  readonly expected: readonly string[];
  /** Told the opening balance about to be written (the journal's sign), before it is: a crash after it leaves it known. */
  readonly keep?: (opening: string) => Promise<void>;
}

/** The mark ({@link saidStateOf}) of a balance nothing was said about. */
const NOTHING_SAID = "||";

/**
 * What has been said about a currency's balance, as a mark that changes with every new word of it: the opening event in
 * effect, «the sum of the operations is the balance», the adjustments of «Оновити залишок». Ids and a flag only.
 */
async function saidStateOf(
  deps: AccountsDeps,
  householdId: string,
  subaccount: { readonly id: string; readonly balanceFromOperations?: boolean },
): Promise<string> {
  const source = { module: "accounts", id: subaccount.id };
  const ids = async (type: "opening-balance" | "balance-adjustment") =>
    (await deps.ledger.liveEntries(householdId, source, type))
      .map((e) => e.id)
      .sort()
      .join(",");
  return [
    await ids("opening-balance"),
    subaccount.balanceFromOperations === true ? "operations" : "",
    await ids("balance-adjustment"),
  ].join("|");
}

export async function balanceStateOf(
  deps: AccountsDeps,
  tx: AccountsTx,
  householdId: string,
  accountId: string,
  currency: string,
): Promise<{ readonly state: string; readonly said: boolean; readonly day: string } | null> {
  const subaccount = (await tx.subaccounts(householdId, accountId)).find((s) => s.currency === currency);
  if (!subaccount) return null;
  const state = await saidStateOf(deps, householdId, subaccount);
  return {
    state,
    said: state !== NOTHING_SAID,
    day: await deps.today(householdId),
  };
}

/**
 * FIN-01@main-flows FR 2, AC1: the balance today of an account created from a file (source `import`). «Початковий
 * залишок» is one event of the subaccount, dated the earliest transaction of the account (today when it has none), for
 * «залишок на сьогодні − сума транзакцій рахунку» (the journal's balance without the opening event). Entered again, the
 * same event is corrected. A manual account keeps the rule of its opening balance: it is refused here.
 */
export function setOpeningBalance(
  deps: AccountsDeps,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  input: { readonly amount: string; readonly currency: string },
  settled: Settled,
): Promise<ManageRefusal | { readonly kind: "set"; readonly handOff: ManagedHandOff | null }>;
export function setOpeningBalance(
  deps: AccountsDeps,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  input: { readonly amount: string; readonly currency: string },
  settled: Settled,
  said: SaidEarlier | undefined,
): Promise<
  | ManageRefusal
  | { readonly kind: "set"; readonly handOff: ManagedHandOff | null }
  | { readonly kind: "superseded" }
  | { readonly kind: "changed-since" }
>;
export async function setOpeningBalance(
  deps: AccountsDeps,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  input: { readonly amount: string; readonly currency: string },
  settled: Settled,
  /** The figure was said earlier (an import's apply, IMP-08@main-flows FR 8, issue #2687). */
  said?: SaidEarlier,
): Promise<
  | ManageRefusal
  | { readonly kind: "set"; readonly handOff: ManagedHandOff | null }
  | { readonly kind: "superseded" }
  | { readonly kind: "changed-since" }
> {
  const { householdId } = caller;
  const account = await managedAccount(deps, tx, householdId, accountId, settled);
  if (refused(account)) return account;
  if (account.source !== "import")
    return { kind: "invalid", issues: [{ field: "accountId", issue: "not_from_file" }] };
  const subaccount = (await tx.subaccounts(householdId, accountId)).find(
    (s) => s.currency === input.currency,
  );
  if (!subaccount) return { kind: "invalid", issues: [{ field: "balance.currency", issue: "invalid" }] };
  const target = typedBalance(account.kind, input.amount, input.currency);
  if (!target) return { kind: "invalid", issues: [{ field: "balance.amount", issue: "invalid" }] };
  const today = said?.day ?? (await deps.today(householdId));
  if (!isCurrencyAcceptedOn(input.currency, today))
    return { kind: "invalid", issues: [{ field: "balance.currency", issue: "invalid" }] };
  const source = { module: "accounts", id: subaccount.id };
  const [live] = await deps.ledger.liveEntries(householdId, source, "opening-balance");
  const before = live ? adjustmentOf(live, subaccount).amount : Money.zero(subaccount.currency);
  const { journal } = await balancesOn(deps, householdId, account, subaccount, today);
  const opening = target.minus(journal.minus(before));
  const date =
    (await deps.ledger.earliestOperationDate(householdId, subaccount.ledgerAccountId, ["opening-balance"])) ??
    today;
  const plan: { kind: "post"; amount: string } | { kind: "correct"; entryId: string; amount: string } | null =
    live
      ? opening.equals(before) && live.operationDate === date
        ? null
        : { kind: "correct", entryId: live.id, amount: opening.toDecimalString() }
      : opening.isZero()
        ? null
        : { kind: "post", amount: opening.toDecimalString() };
  if (said) {
    // Under the account's lock. The figure already standing (this very write, made before) is not a newer one.
    const stands = !plan && (live !== undefined || subaccount.balanceFromOperations === true);
    if (!stands && !said.expected.includes(await saidStateOf(deps, householdId, subaccount)))
      return { kind: "superseded" };
    // The figure was over the operations of then: over any others it would take them into the opening balance.
    let operations = journal.minus(before);
    for (const entry of await deps.ledger.liveEntries(householdId, source, "balance-adjustment"))
      operations = operations.minus(adjustmentOf(entry, subaccount).amount);
    if (!operations.equals(Money.of(said.operations, subaccount.currency))) return { kind: "changed-since" };
    await said.keep?.(opening.toDecimalString());
  }
  if (!plan) {
    if (!live) await tx.setBalanceFromOperations(householdId, subaccount.id);
    return { kind: "set", handOff: null };
  }
  const handOff = await handOver(deps, tx, householdId, {
    accountId,
    actor: actorOf(caller),
    channel: "web",
    moves: [
      {
        op: "opening",
        subaccountId: subaccount.id,
        currency: subaccount.currency,
        ledgerAccountId: subaccount.ledgerAccountId,
        date,
        plan,
        audit: {
          before: live ? { amount: before.toDecimalString(), date: live.operationDate } : null,
        },
      },
    ],
    status: null,
  });
  return { kind: "set", handOff };
}

/**
 * IMP-16@main-flows FR 3 (issue #1653 item 2): the opening balance of a currency as «Скасувати імпорт» finds it, a
 * decimal string in the journal's sign, or null when the subaccount has no live opening event. A read: nothing changes.
 */
export async function openingBalanceOf(
  deps: AccountsDeps,
  tx: AccountsTx,
  householdId: string,
  accountId: string,
  currency: string,
): Promise<{ readonly kind: "read"; readonly amount: string | null } | { readonly kind: "not-found" }> {
  const account = await tx.account(householdId, accountId);
  if (!account) return { kind: "not-found" };
  const subaccount = (await tx.subaccounts(householdId, accountId)).find((s) => s.currency === currency);
  if (!subaccount) return { kind: "not-found" };
  const [live] = await deps.ledger.liveEntries(
    householdId,
    { module: "accounts", id: subaccount.id },
    "opening-balance",
  );
  return { kind: "read", amount: live ? adjustmentOf(live, subaccount).amount.toDecimalString() : null };
}

/**
 * IMP-16@main-flows FR 3 (issue #1653 item 2): «Скасувати імпорт» puts the opening balance of a currency back to what it
 * was before the batch set it (`amount`; null — there was none, so the event goes to zero). The one live event is
 * corrected keeping its date, never a second added; the same figure again changes nothing (idempotent). Any account of
 * the space, not only one made from a file: «Це мій наявний» takes the batch's opening balance too.
 */
export async function restoreOpeningBalance(
  deps: AccountsDeps,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  input: { readonly amount: string | null; readonly currency: string; readonly expected?: string | null },
  settled: Settled,
): Promise<
  | ManageRefusal
  | { readonly kind: "set"; readonly handOff: ManagedHandOff | null }
  | { readonly kind: "changed" }
> {
  const { householdId } = caller;
  const account = await managedAccount(deps, tx, householdId, accountId, settled);
  if (refused(account)) return account;
  const subaccount = (await tx.subaccounts(householdId, accountId)).find(
    (s) => s.currency === input.currency,
  );
  if (!subaccount) return { kind: "invalid", issues: [{ field: "balance.currency", issue: "invalid" }] };
  const [live] = await deps.ledger.liveEntries(
    householdId,
    { module: "accounts", id: subaccount.id },
    "opening-balance",
  );
  // No event now and none before: nothing to put back.
  if (!live) return { kind: "set", handOff: null };
  const before = adjustmentOf(live, subaccount).amount;
  const target = Money.of(input.amount ?? "0", subaccount.currency);
  if (target.equals(before)) return { kind: "set", handOff: null };
  // A figure other than the one the batch left was set since (by the person or a later batch): it stays.
  if (
    input.expected !== undefined &&
    (input.expected === null || !Money.of(input.expected, subaccount.currency).equals(before))
  )
    return { kind: "changed" };
  const handOff = await handOver(deps, tx, householdId, {
    accountId,
    actor: actorOf(caller),
    channel: "web",
    moves: [
      {
        op: "opening",
        subaccountId: subaccount.id,
        currency: subaccount.currency,
        ledgerAccountId: subaccount.ledgerAccountId,
        date: live.operationDate,
        // A figure of zero is no journal event (it «moves no amount»): the live one is reversed instead, and a later
        // «Вказати залишок» posts a new one.
        plan: target.isZero()
          ? { kind: "reverse", entryId: live.id }
          : { kind: "correct", entryId: live.id, amount: target.toDecimalString() },
        audit: { before: { amount: before.toDecimalString(), date: live.operationDate } },
      },
    ],
    status: null,
  });
  return { kind: "set", handOff };
}

/**
 * IMP-16@main-flows FR 3: an account the import made goes away with the import when nothing else lives on it. Accounts
 * have no delete (the journal is only appended to): the account is closed today, as «Закрити» does with a zero balance,
 * and marked `import_removed_at`, so the lists and the duplicate check skip it and a new import can make the account
 * again. `kept` — the account holds money or movements that are not zero (the caller's own check names the reason);
 * `already` — taken away before (a repeated cancel); `not-from-file` — a manual account is never taken away.
 */
export async function removeImportedAccount(
  deps: AccountsDeps,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  settled: Settled,
): Promise<
  | { readonly kind: "removed"; readonly handOff: ManagedHandOff }
  | { readonly kind: "already" | "kept" | "not-found" | "not-from-file" | "postings-pending" }
> {
  const { householdId } = caller;
  const row = await tx.lockAccount(householdId, accountId);
  if (!row) return { kind: "not-found" };
  if (row.source !== "import") return { kind: "not-from-file" };
  if (row.status === "closed")
    return (await tx.importRemoved(householdId, accountId)) ? { kind: "already" } : { kind: "kept" };
  const today = await deps.today(householdId);
  const result = await closeAccount(
    deps,
    tx,
    caller,
    accountId,
    { closedOn: today, settlement: null },
    settled,
  );
  if (result.kind === "postings-pending") return { kind: "postings-pending" };
  if (result.kind !== "account-closed") return { kind: "kept" };
  await tx.markImportRemoved(householdId, accountId);
  return { kind: "removed", handOff: result.handOff };
}

/**
 * Deleting the adjustment (FIN-04 FR 11, AC7): its reversal brings the previous balance back. Only the adjustment in
 * effect is found by its id; one changed or deleted since is «not found». `balance` is the balance once the hand-off is
 * done.
 */
export async function deleteAdjustment(
  deps: AccountsDeps,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  adjustmentId: string,
): Promise<
  | ManageRefusal
  | {
      readonly kind: "deleted";
      readonly handOff: ManagedHandOff;
      readonly currency: string;
      readonly balance: Money;
    }
> {
  const { householdId } = caller;
  const account = await managedAccount(deps, tx, householdId, accountId);
  if (refused(account)) return account;
  for (const s of await tx.subaccounts(householdId, accountId)) {
    const before = await liveAdjustment(deps, householdId, s);
    if (before?.entryId !== adjustmentId) continue;
    const today = await deps.today(householdId);
    const handOff = await handOver(deps, tx, householdId, {
      accountId,
      actor: actorOf(caller),
      channel: "web",
      moves: [adjustMove(s, { kind: "reverse", entryId: before.entryId }, today, before)!],
      status: null,
    });
    // An adjustment is dated today at the latest, so today's balance loses all of it.
    const balance = (await shownOn(deps, householdId, account, s, today)).minus(before.amount);
    return { kind: "deleted", handOff, currency: s.currency, balance };
  }
  return { kind: "not-found" };
}

/**
 * A statement's closing balance for the account (IMP-17@PoC FR 3, FR 4). `choice` is the answer to a mismatch:
 * `update` — «Застосувати й оновити залишок до виписки» (the user's action: the adjustment is created or changed,
 * audited as theirs, `actorId`); `keep` — «Застосувати без оновлення залишку» (the statement's balance is kept for the
 * account card, no adjustment is touched); absent — the figures agreed, a temporary adjustment is only recounted.
 */
export interface StatementInput {
  readonly accountId: string;
  readonly statementEnd: string;
  readonly closingBalance: Money;
  readonly choice?: "update" | "keep";
  readonly actorId?: string;
}

export type StatementResult =
  | { readonly kind: "none" | "changed" | "deleted" }
  /** A manual account's adjustment is permanent: a statement does not recount it. */
  | { readonly kind: "permanent" }
  | { readonly kind: "not-found" | "closed" }
  /** Row 198 (#409 item 4): a transaction of the account is not in the journal yet; nothing changed, try again later. */
  | { readonly kind: "postings-pending" }
  /** The statement's end is not a date, is in the future, or is before the account's opening (#228). */
  | { readonly kind: "bad-date" };

/**
 * The recount of a temporary adjustment by a statement with a closing balance (FIN-12 FR 15, AC15), for the import of
 * statements: the new difference is the bank's balance minus the account's balance without the adjustment on the
 * statement's end; zero removes the adjustment, another amount changes it, dated the statement's end. The system
 * never creates an adjustment by itself (FIN-04 FR 11). Audited as the system's, through the import channel.
 */
export async function reconcileStatement(
  deps: AccountsDeps,
  tx: AccountsTx,
  householdId: string,
  input: StatementInput,
  settled: Settled,
): Promise<{ readonly result: StatementResult; readonly handOff: ManagedHandOff | null }> {
  const account = await managedAccount(deps, tx, householdId, input.accountId, settled);
  const done = (result: StatementResult) => ({ result, handOff: null });
  if (refused(account))
    return done(
      account.kind === "closed" || account.kind === "postings-pending"
        ? { kind: account.kind }
        : { kind: "not-found" },
    );
  // The caller passes the space of its principal after its own check of rights; the date is checked here (#228).
  if (
    !isCalendarDate(input.statementEnd) ||
    input.statementEnd > (await deps.today(householdId)) ||
    input.statementEnd < account.openedOn
  )
    return done({ kind: "bad-date" });
  const subaccount = (await tx.subaccounts(householdId, account.id)).find(
    (s) => s.currency === input.closingBalance.currency,
  );
  if (!subaccount) return done({ kind: "not-found" });
  if (input.choice === "keep") {
    // FR 4: nothing is adjusted; the card shows the difference until a reconciled statement closes it.
    await tx.setStatementBalance(householdId, subaccount.id, {
      balance: input.closingBalance.toDecimalString(),
      on: input.statementEnd,
    });
    return done({ kind: "none" });
  }
  const before = await liveAdjustment(deps, householdId, subaccount);
  if (before && permanent(account)) return done({ kind: "permanent" });
  // A reconciled statement closes the difference it left (FR 4).
  if (subaccount.statementBalance) await tx.setStatementBalance(householdId, subaccount.id, null);
  const onEnd = await shownOn(deps, householdId, account, subaccount, input.statementEnd);
  const included =
    before && before.date <= input.statementEnd ? before.amount : Money.zero(subaccount.currency);
  const withoutAdjustment = onEnd.minus(included);
  const create = input.choice === "update" && !before;
  const plan = create
    ? ({ kind: "post", amount: input.closingBalance.minus(withoutAdjustment) } as const)
    : statementPlan(withoutAdjustment, input.closingBalance, before, input.statementEnd);
  const move =
    plan.kind === "post" && plan.amount.isZero()
      ? null
      : adjustMove(subaccount, plan, input.statementEnd, before);
  if (!move) return done({ kind: "none" });
  const handOff = await handOver(deps, tx, householdId, {
    accountId: account.id,
    actor:
      input.choice === "update" && input.actorId ? { kind: "user", id: input.actorId } : { kind: "system" },
    channel: "import",
    moves: [move],
    status: null,
  });
  return { result: { kind: plan.kind === "reverse" ? "deleted" : "changed" }, handOff };
}

/** An adjustment as a statement's batch keeps it: the amount a decimal string in the currency's units, and its date. */
export interface StatementAdjustment {
  readonly amount: string;
  readonly date: string;
}

/**
 * IMP-17@PoC FR 3: the adjustment in effect on one currency of the account, for the import's record of what its batch
 * changed (under the account's lock). Null — none.
 */
export async function statementAdjustment(
  deps: Pick<AccountsDeps, "ledger">,
  tx: AccountsTx,
  householdId: string,
  accountId: string,
  currency: string,
): Promise<
  { readonly kind: "found"; readonly adjustment: StatementAdjustment | null } | { readonly kind: "not-found" }
> {
  // The account's row locked, its own earlier changes finished: the journal shows the adjustment as it stands.
  if (!(await tx.lockAccount(householdId, accountId))) return { kind: "not-found" };
  await finishPending(deps, tx, householdId, accountId);
  const subaccount = (await tx.subaccounts(householdId, accountId)).find((s) => s.currency === currency);
  if (!subaccount) return { kind: "not-found" };
  const live = await liveAdjustment(deps, householdId, subaccount);
  return { kind: "found", adjustment: live && { amount: live.amount.toDecimalString(), date: live.date } };
}

/** What a file's closing balance is compared with before an import sets it by itself (IMP-17@engine). */
export interface StatementState {
  /** The date of the currency's latest operation or bank balance; null — none. */
  readonly latest: string | null;
  /** The date of its latest balance alone (the bank's one kept for the card, the adjustment in effect); null — none. */
  readonly balanceOn: string | null;
  readonly openedOn: string;
  /** A manual account's adjustment is permanent: a statement does not change it. */
  readonly locked: boolean;
}

/** Null — the account or its currency is not in the space. Read only. */
export async function statementState(
  deps: Pick<AccountsDeps, "ledger">,
  tx: AccountsTx,
  householdId: string,
  accountId: string,
  currency: string,
): Promise<StatementState | null> {
  const account = await tx.account(householdId, accountId);
  if (!account) return null;
  const subaccount = (await tx.subaccounts(householdId, account.id)).find((s) => s.currency === currency);
  if (!subaccount) return null;
  const adjustment = await liveAdjustment(deps, householdId, subaccount);
  const newest = (...dates: (string | null | undefined)[]) =>
    dates
      .flatMap((date) => (date ? [date] : []))
      .sort()
      .at(-1) ?? null;
  const balanceOn = newest(subaccount.statementBalanceOn, adjustment?.date);
  return {
    latest: newest(await deps.ledger.latestOperationDate(householdId, subaccount.ledgerAccountId), balanceOn),
    balanceOn,
    openedOn: account.openedOn,
    locked: permanent(account) && adjustment !== null,
  };
}

/** A batch's rollback of its statement step (IMP-17@PoC FR 3). */
export interface StatementRollbackInput {
  readonly accountId: string;
  readonly currency: string;
  readonly statementEnd: string;
  /** The closing balance the batch kept for the card («keep»), a decimal string. */
  readonly closing: string;
  /** The adjustment before the batch's step and as it left it; null — none. */
  readonly before: StatementAdjustment | null;
  readonly after: StatementAdjustment | null;
  readonly actorId: string;
}

export type StatementRollbackResult =
  | { readonly kind: "restored" | "none" }
  /** The adjustment was changed or deleted by the person since the batch: it stays as it is now. */
  | { readonly kind: "changed-since" }
  | { readonly kind: "not-found" | "closed" | "postings-pending" };

/**
 * IMP-17@PoC FR 3: a batch's rollback gives the adjustment back as it was before its step: created by the batch — reversed,
 * changed (or removed) by it — its previous amount and date. The statement balance kept for the card goes too. Only
 * when the adjustment in effect is the one the batch left (`after`); one the person changed since stays. Audited as the
 * rolling person's, through the import channel.
 */
export async function rollbackStatement(
  deps: AccountsDeps,
  tx: AccountsTx,
  householdId: string,
  input: StatementRollbackInput,
  settled: Settled,
): Promise<{ readonly result: StatementRollbackResult; readonly handOff: ManagedHandOff | null }> {
  const account = await managedAccount(deps, tx, householdId, input.accountId, settled);
  const done = (result: StatementRollbackResult) => ({ result, handOff: null });
  if (refused(account))
    return done(
      account.kind === "closed" || account.kind === "postings-pending"
        ? { kind: account.kind }
        : { kind: "not-found" },
    );
  const subaccount = (await tx.subaccounts(householdId, account.id)).find(
    (s) => s.currency === input.currency,
  );
  if (!subaccount) return done({ kind: "not-found" });
  if (
    subaccount.statementBalanceOn === input.statementEnd &&
    subaccount.statementBalance !== null &&
    subaccount.statementBalance !== undefined &&
    Money.of(subaccount.statementBalance, input.currency).equals(Money.of(input.closing, input.currency))
  )
    await tx.setStatementBalance(householdId, subaccount.id, null);
  const live = await liveAdjustment(deps, householdId, subaccount);
  const eq = (a: StatementAdjustment | null, b: StatementAdjustment | null) =>
    a === null || b === null
      ? a === b
      : Money.of(a.amount, input.currency).equals(Money.of(b.amount, input.currency)) && a.date === b.date;
  const current = live && { amount: live.amount.toDecimalString(), date: live.date };
  if (!eq(current, input.after)) return done({ kind: "changed-since" });
  if (eq(input.before, input.after)) return done({ kind: "none" });
  const before = input.before;
  const plan: AdjustmentPlan = !before
    ? { kind: "reverse", entryId: live!.entryId }
    : live
      ? { kind: "correct", entryId: live.entryId, amount: Money.of(before.amount, input.currency) }
      : { kind: "post", amount: Money.of(before.amount, input.currency) };
  const move = adjustMove(subaccount, plan, before?.date ?? (await deps.today(householdId)), live);
  if (!move) return done({ kind: "none" });
  const handOff = await handOver(deps, tx, householdId, {
    accountId: account.id,
    actor: { kind: "user", id: input.actorId },
    channel: "import",
    moves: [move],
    status: null,
  });
  return { result: { kind: "restored" }, handOff };
}
