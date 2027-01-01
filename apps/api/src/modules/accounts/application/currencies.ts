import { Money } from "@willowsum/domain-kernel";
import {
  checkAddedCurrency,
  freePosition,
  ledgerTypeOf,
  openingEventAmount,
  removalIssue,
  type AddedCurrencyInput,
  type FieldIssue,
} from "../domain/index.ts";
import { adjustmentOf } from "./adjustments.ts";
import {
  findDuplicate,
  NUMBER_FIELD,
  type AccountsDeps,
  type AccountsTx,
  type Caller,
  type StoredSubaccount,
} from "./accounts.ts";
import { openSubaccount, type AuditChange, type HandOff, type HandOffSubaccount } from "./hand-off.ts";
import { finishPending, nothingSince, type Settled } from "./manage.ts";

/**
 * The currencies (wallets) of an existing account (IMP-02@PoC FR 1, FR 13–15, AC13, AC14; FIN-01@PoC FR 12; FIN-12@PoC
 * FR 4; wave 2 row 18): a multi-currency account is a container with a subaccount per currency, the same model for a
 * manual account and an imported one. Accounts have kept their currencies as subaccounts since FIN-01 (one per
 * currency, position 0 the main one), so an existing account already is a container with one wallet in its currency:
 * no data moves (FR 13).
 *
 * «+ додати ще валюту» in «Основне», in the accounts transaction with the account's row locked:
 *
 * 1. the currency is checked against the account as it is (a current account, not one it has, at most 10, the balance
 *    and the date) and the duplicate rule applied (the same institution, number and currency, FIN-01 FR 25);
 * 2. the subaccount with the id of its ledger account, at the first free position;
 * 3. the hand-off job (ARC-04 FR 2, hand-off.ts `currency-changed`): once it has committed, the ledger account and
 *    «Початковий залишок» on its date (none for a zero balance), then the audit entry — right away from the route, and
 *    from the worker if that fails.
 *
 * Removing a currency, in the same way: the main currency stays; a wallet with transactions stays (no entry in effect
 * besides «Початковий залишок»). First the hand-offs of the account not done yet are finished — the wallet's own ledger
 * account and opening balance, and the journal moves of managing — so the check reads the journal they leave. Then the
 * subaccount is deleted and the hand-off reverses its opening balance in the journal (which is only appended to) and
 * writes the audit entry. The wallet's ledger account stays, at zero.
 */

export type CurrencyRefusal =
  | { readonly kind: "not-found" }
  | { readonly kind: "closed" }
  | { readonly kind: "invalid"; readonly issues: readonly FieldIssue[] }
  | { readonly kind: "duplicate" }
  | { readonly kind: "main-currency" }
  | { readonly kind: "has-transactions" }
  /** A merge into the account not handed over yet may still move transactions onto this wallet (FIN-12 FR 12). */
  | { readonly kind: "postings-pending" };

export type CurrencyResult =
  | CurrencyRefusal
  | { readonly kind: "added"; readonly handOff: HandOff }
  | { readonly kind: "removed"; readonly handOff: HandOff };

/** «Початковий залишок» is the wallet's starting point, not a transaction (FIN-01 FR 7; as in settings.ts). */
const NOT_TRANSACTIONS = ["opening-balance"] as const;

const field = (currency: string, name: string) => `currencies.${currency}.${name}`;

/** «+ додати ще валюту» on an existing account (IMP-02 FR 15, AC14; FIN-01 FR 12, AC4). */
export async function addCurrency(
  deps: Pick<AccountsDeps, "newId" | "seal" | "today">,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  input: AddedCurrencyInput,
): Promise<CurrencyRefusal | Extract<CurrencyResult, { kind: "added" }>> {
  const { householdId } = caller;
  const account = await tx.lockAccount(householdId, accountId);
  if (!account) return { kind: "not-found" };
  if (account.status === "closed") return { kind: "closed" };
  const subaccounts = await tx.subaccounts(householdId, accountId);
  const checked = checkAddedCurrency(
    account,
    subaccounts.map((s) => s.currency),
    input,
    await deps.today(householdId),
  );
  if ("issues" in checked) return { kind: "invalid", issues: checked.issues };
  const { balance, date } = checked.opening;

  if (account.numberLast4 !== null) {
    // The same lock as a create (FIN-01 FR 25): two requests cannot both pass the duplicate check.
    await tx.lockCreations(householdId);
    const full =
      account.numberSealed === null
        ? null
        : await deps.seal.open(householdId, NUMBER_FIELD, account.numberSealed);
    const duplicate = await findDuplicate(deps, tx, householdId, {
      institutionKey: account.institutionKey,
      number: { last4: account.numberLast4, full },
      currencies: [balance.currency],
      exceptAccountId: accountId,
    });
    if (duplicate) return { kind: "duplicate" };
  }

  const position = freePosition(subaccounts.map((s) => s.position));
  if (position === null) return { kind: "invalid", issues: [{ field: "currency", issue: "too_many" }] };
  const subaccount: StoredSubaccount = {
    id: deps.newId(),
    accountId,
    currency: balance.currency,
    position,
    // The ledger account is opened by the hand-off under this id, after the commit (ARC-04).
    ledgerAccountId: deps.newId(),
    balanceDate: date,
  };
  await tx.insertSubaccount(householdId, subaccount);
  const added: HandOffSubaccount = {
    subaccountId: subaccount.id,
    ledgerAccountId: subaccount.ledgerAccountId,
    ledgerType: ledgerTypeOf(account.kind),
    currency: subaccount.currency,
    opening: balance.isZero() ? null : openingEventAmount(account.kind, balance).toDecimalString(),
    date,
  };
  const changes: AuditChange[] = [
    { field: field(balance.currency, "currency"), before: null, after: balance.currency, sensitive: false },
    {
      field: field(balance.currency, "openingBalance"),
      before: null,
      after: balance.toDecimalString(),
      sensitive: false,
    },
    { field: field(balance.currency, "balanceDate"), before: null, after: date, sensitive: false },
  ];
  const handOff = await handOver(deps, tx, caller, accountId, { added, removed: null, changes });
  return { kind: "added", handOff };
}

/**
 * Whether any of these wallets of the account (its row locked by the caller) has a transaction — the one question of
 * IMP-02 FR 15 (removing a currency) and FIN-12 FR 5 («Кредит» ↔ «Кредитна картка»), #290 item 3. First the
 * account's hand-offs not done yet are finished — the wallets' own ledger accounts and opening balances, and the
 * journal moves of managing (under this row lock, as those changes ran) — so the journal is read as they leave it.
 * Then: an entry in effect besides «Початковий залишок» (an adjustment of «Оновити залишок» is one, FIN-12 FR 14), or a
 * transaction the journal does not hold yet — «Очікує», or a hand-off not run — that a module keeping subaccount ids
 * answers for (`WalletUsage`).
 */
export async function walletsWithTransactions(
  deps: Pick<AccountsDeps, "ledger" | "walletUsage">,
  tx: AccountsTx,
  householdId: string,
  accountId: string,
  wallets: readonly Pick<StoredSubaccount, "id" | "ledgerAccountId">[],
  /** IMP-16@main-flows FR 3: a transaction rolled back does not count (a module that cannot tell counts it). */
  liveOnly = false,
): Promise<boolean> {
  const ids = new Set(wallets.map((w) => w.id));
  for (const pending of await tx.pendingOpenings(householdId, accountId))
    for (const s of pending) if (ids.has(s.subaccountId)) await openSubaccount(deps.ledger, householdId, s);
  await finishPending(deps, tx, householdId, accountId);

  for (const w of wallets)
    if (await deps.ledger.hasLiveEntries(householdId, w.ledgerAccountId, NOT_TRANSACTIONS)) return true;
  for (const usage of deps.walletUsage) {
    const used = liveOnly && usage.live ? usage.live : usage.used;
    if ((await used.call(usage, householdId, [...ids])).size > 0) return true;
  }
  return false;
}

/** Removing a currency of an account (IMP-02 FR 15, AC14): only one that is not the main one and has no transactions. */
export async function removeCurrency(
  deps: Pick<AccountsDeps, "ledger" | "newId" | "walletUsage">,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  currency: string,
): Promise<CurrencyRefusal | Extract<CurrencyResult, { kind: "removed" }>> {
  const { householdId } = caller;
  const account = await tx.lockAccount(householdId, accountId);
  if (!account) return { kind: "not-found" };
  if (account.status === "closed") return { kind: "closed" };
  const subaccount = (await tx.subaccounts(householdId, accountId)).find((s) => s.currency === currency);
  if (!subaccount) return { kind: "not-found" };
  if (subaccount.position === 0) return { kind: "main-currency" };
  // Security review pr781 B2: the merged account's transactions of this currency are not on the wallet yet.
  if (await tx.mergePending(householdId, accountId)) return { kind: "postings-pending" };

  const used = await walletsWithTransactions(deps, tx, householdId, accountId, [subaccount]);
  const issue = removalIssue(subaccount.position, used);
  if (issue === "has_transactions") return { kind: "has-transactions" };
  if (issue === "main_currency") return { kind: "main-currency" };
  return dropWallet(deps, tx, caller, account, subaccount);
}

/** Takes the wallet away (the caller checked it may go): its opening balance is reversed by the hand-off. */
async function dropWallet(
  deps: Pick<AccountsDeps, "ledger" | "newId">,
  tx: AccountsTx,
  caller: Caller,
  account: { readonly kind: Parameters<typeof ledgerTypeOf>[0] },
  subaccount: StoredSubaccount,
): Promise<Extract<CurrencyResult, { kind: "removed" }>> {
  const { householdId } = caller;
  const accountId = subaccount.accountId;
  const currency = subaccount.currency;
  const [opening] = await deps.ledger.liveEntries(
    householdId,
    { module: "accounts", id: subaccount.id },
    "opening-balance",
  );
  const openingAmount = opening ? adjustmentOf(opening, subaccount).amount : Money.zero(subaccount.currency);
  await tx.deleteSubaccount(householdId, subaccount.id);
  const changes: AuditChange[] = [
    { field: field(currency, "currency"), before: currency, after: null, sensitive: false },
    {
      field: field(currency, "openingBalance"),
      // From the holder's side, as it was entered (a debt positive).
      before: openingEventAmount(account.kind, openingAmount).toDecimalString(),
      after: null,
      sensitive: false,
    },
    { field: field(currency, "balanceDate"), before: subaccount.balanceDate, after: null, sensitive: false },
  ];
  const handOff = await handOver(deps, tx, caller, accountId, {
    added: null,
    removed: { subaccountId: subaccount.id, openingEntryId: opening?.id ?? null },
    changes,
  });
  return { kind: "removed", handOff };
}

async function handOver(
  deps: Pick<AccountsDeps, "newId">,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  change: Pick<Extract<HandOff, { kind: "currency-changed" }>, "added" | "removed" | "changes">,
): Promise<HandOff> {
  const handOff: HandOff = {
    kind: "currency-changed",
    accountId,
    actorAccountId: caller.accountId,
    changeId: deps.newId(),
    ...change,
  };
  await tx.enqueueHandOff(caller.householdId, handOff, handOff.changeId);
  return handOff;
}

/**
 * IMP-02 FR 2, AC1: the wallets an applied import batch needs (module transactions, `writeImport`): each currency the
 * account has no wallet for gets one — empty (no opening balance, dated the account's opening) — and one hand-off opens
 * their ledger accounts and writes the audit entry. A currency the account has already is left alone, so a retry adds
 * nothing. Only an account of kind `current` takes more currencies (as «+ додати ще валюту»); another kind, a closed
 * or an unknown account — `null`, nothing changed. The caller holds the import lock of the account; the account's row
 * lock and money lock are taken here (`lockAccount`). A single-currency account takes only the currencies in `decided`
 * (IMP-02@main-flows FR 3, AC3: the person's «+ додати ще валюту»; at most 10 currencies as everywhere).
 */
export async function ensureWallets(
  deps: Pick<AccountsDeps, "newId">,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  currencies: readonly string[],
  decided: readonly string[] = [],
): Promise<{ readonly added: readonly string[] } | null> {
  const { householdId } = caller;
  const account = await tx.lockAccount(householdId, accountId);
  if (!account || account.status === "closed") return null;
  const subaccounts = await tx.subaccounts(householdId, accountId);
  const have = new Set(subaccounts.map((s) => s.currency));
  const wanted = [...new Set(currencies)].filter((c) => !have.has(c)).sort();
  if (wanted.length === 0) return { added: [] };
  // IMP-02 FR 3: a single-currency account (one wallet, as the parse reads it: `multiCurrency` is more than one) never
  // takes a currency from a file, also when the person confirmed the account despite its currency — the row is refused.
  // G14 part 2 (IMP-02@main-flows FR 3, AC3): except for a currency the person decided to add («+ додати ще валюту»).
  if (subaccounts.length < 2 && !wanted.every((c) => decided.includes(c))) return null;
  const taken = subaccounts.map((s) => s.position);
  const created: StoredSubaccount[] = [];
  for (const currency of wanted) {
    // Same rules as «+ додати ще валюту» (kind, a valid code, the number of currencies), with a zero balance.
    const checked = checkAddedCurrency(
      account,
      [...have, ...created.map((c) => c.currency)],
      { currency, amount: "0", date: account.openedOn },
      account.openedOn,
    );
    if ("issues" in checked) return null;
    const position = freePosition([...taken, ...created.map((c) => c.position)]);
    if (position === null) return null;
    created.push({
      id: deps.newId(),
      accountId,
      currency,
      position,
      ledgerAccountId: deps.newId(),
      balanceDate: account.openedOn,
      // IMP-08@main-flows FR 8: an account the import made is not asked for the balance of a wallet the import adds.
      balanceFromOperations: account.source === "import",
    });
  }
  const changes: AuditChange[] = [];
  for (const s of created) {
    await tx.insertSubaccount(householdId, s);
    changes.push(
      { field: field(s.currency, "currency"), before: null, after: s.currency, sensitive: false },
      { field: field(s.currency, "openingBalance"), before: null, after: "0", sensitive: false },
      { field: field(s.currency, "balanceDate"), before: null, after: s.balanceDate, sensitive: false },
    );
  }
  // One hand-off per wallet (a hand-off carries one added subaccount): each with its own change id and audit entry.
  for (const [i, s] of created.entries()) {
    await handOver(deps, tx, caller, accountId, {
      added: {
        subaccountId: s.id,
        ledgerAccountId: s.ledgerAccountId,
        ledgerType: ledgerTypeOf(account.kind),
        currency: s.currency,
        opening: null,
        date: s.balanceDate,
      },
      removed: null,
      changes: changes.slice(i * 3, i * 3 + 3),
    });
  }
  return { added: created.map((c) => c.currency) };
}

/**
 * IMP-16@main-flows FR 3 (owner, 2026-12-14, #1782): a currency (wallet) an import added to an existing account goes
 * with the import's cancel when it has no other records. Called after the batch's transactions are rolled back and
 * their postings settled (`settled`, as for an imported account). The wallet stays (`kept`) when it is the main one,
 * has a transaction that is not rolled back, a live entry besides «Початковий залишок», or a non-zero opening balance
 * (the person's or a later batch's); `already` — it is not there (a repeated cancel). Idempotent. The caller's
 * account row lock is taken here; the wallet's removal and its audit entry are the same as «Прибрати валюту».
 */
export async function removeImportedWallet(
  deps: Pick<AccountsDeps, "ledger" | "newId" | "walletUsage" | "pendingPostings">,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  currency: string,
  settled: Settled,
): Promise<
  | Extract<CurrencyResult, { kind: "removed" }>
  | { readonly kind: "already" | "kept" | "not-found" | "postings-pending" }
> {
  const { householdId } = caller;
  const account = await tx.lockAccount(householdId, accountId);
  if (!account) return { kind: "not-found" };
  const subaccount = (await tx.subaccounts(householdId, accountId)).find((s) => s.currency === currency);
  if (!subaccount) return { kind: "already" };
  if (walletIsFixed(account, subaccount)) return { kind: "kept" };
  if (
    (await tx.mergePending(householdId, accountId)) ||
    !(await nothingSince(deps, householdId, accountId, settled))
  )
    return { kind: "postings-pending" };
  if (await walletsWithTransactions(deps, tx, householdId, accountId, [subaccount], true))
    return { kind: "kept" };
  if (await walletHasOwnRecords(deps, householdId, subaccount)) return { kind: "kept" };
  return dropWallet(deps, tx, caller, account, subaccount);
}

/** IMP-16@main-flows FR 3 (#1801): the main wallet and a closed account's wallet are never taken away by a cancel. */
function walletIsFixed(
  account: { readonly status: string },
  subaccount: Pick<StoredSubaccount, "position">,
): boolean {
  return account.status === "closed" || subaccount.position === 0;
}

/**
 * IMP-16@main-flows FR 3 (#1801): the records the accounts module itself keeps on a wallet — a live entry besides
 * «Початковий залишок», or a non-zero opening balance (the person's or a later batch's). The one check the cancel's step
 * and its dialog share, so the dialog never says «зникне» about a wallet the step keeps.
 */
async function walletHasOwnRecords(
  deps: Pick<AccountsDeps, "ledger">,
  householdId: string,
  subaccount: StoredSubaccount,
): Promise<boolean> {
  if (await deps.ledger.hasLiveEntries(householdId, subaccount.ledgerAccountId, NOT_TRANSACTIONS))
    return true;
  const [opening] = await deps.ledger.liveEntries(
    householdId,
    { module: "accounts", id: subaccount.id },
    "opening-balance",
  );
  return !!opening && !adjustmentOf(opening, subaccount).amount.isZero();
}

/**
 * IMP-16@main-flows FR 3 (#1801), the dialog's read: of `wallets` (account, currency), those `removeImportedWallet` keeps
 * for the accounts module's own reasons (main or closed, own entries, non-zero opening), as `accountId/CURRENCY` keys, the
 * account's id lower-case. Read only; a wallet not there is not in the set.
 */
export async function walletsKeptByAccounts(
  deps: Pick<AccountsDeps, "ledger">,
  tx: AccountsTx,
  householdId: string,
  wallets: readonly { readonly accountId: string; readonly currency: string }[],
): Promise<ReadonlySet<string>> {
  const kept = new Set<string>();
  for (const accountId of new Set(wallets.map((w) => w.accountId))) {
    const account = await tx.account(householdId, accountId);
    if (!account) continue;
    const subaccounts = await tx.subaccounts(householdId, accountId);
    for (const w of wallets) {
      if (w.accountId !== accountId) continue;
      const sub = subaccounts.find((s) => s.currency === w.currency);
      if (sub && (walletIsFixed(account, sub) || (await walletHasOwnRecords(deps, householdId, sub))))
        kept.add(`${accountId.toLowerCase()}/${w.currency}`);
    }
  }
  return kept;
}
