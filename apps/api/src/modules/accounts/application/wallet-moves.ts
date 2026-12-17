import {
  freePosition,
  joinIssues,
  splitAccountName,
  splitIssue,
  undoable,
  CURRENCIES_MAX,
  type FieldIssue,
} from "../domain/index.ts";
import type {
  AccountsDeps,
  AccountsTx,
  Caller,
  StoredAccount,
  StoredOwner,
  StoredWalletMove,
} from "./accounts.ts";
import type { AuditChange, WalletMovedHandOff } from "./hand-off.ts";

/**
 * «Винести в окремий рахунок», «Приєднати рахунок як гаманець» and «Скасувати» (IMP-02@main-flows FR 2, AC2; issue
 * #1772). A wallet is a subaccount with its own ledger account, and the journal's entries are on that ledger account, so
 * moving the wallet to another account moves nothing in the journal: the wallet row changes its account, keeps its id and
 * ledger account, and its balance, «Початковий залишок» and transactions go with it. The transactions' rows follow in the
 * hand-off (module transactions), where a transfer between this wallet and a wallet of the old account becomes a transfer
 * between accounts by itself — each side is on its own account.
 *
 * Decisions (the lead's, 2026-12-17; the owner has not approved them):
 * - the main wallet (position 0) stays with its account, so an account always keeps one — and a single-currency account
 *   has nothing to split;
 * - the new account copies the kind, institution, number, note and owners with their shares of the old one, is active,
 *   not a favourite, with the name «<рахунок> · <валюта>»; it needs no duplicate check (the old account loses that
 *   currency in the same transaction);
 * - «Приєднати» is for two current accounts, the joined one with one currency the other has not and with the same owners
 *   and shares; it is closed pointing at the account joined to (as a merge), and cannot be undone;
 * - «Скасувати» of a split, within 7 days of it (the 7th day included), puts the wallet back with everything on it now
 *   — transactions made since too — and closes the account the split made; it is refused when that account was changed
 *   (another wallet, closed) or the old one has taken the currency again or is closed.
 */

export type WalletMoveRefusal =
  | { readonly kind: "not-found" }
  | { readonly kind: "closed" }
  | { readonly kind: "invalid"; readonly issues: readonly FieldIssue[] }
  | { readonly kind: "main-currency" }
  | { readonly kind: "postings-pending" }
  /** Not a split, already undone, or the accounts are not as the split left them. */
  | { readonly kind: "not-undoable" }
  | { readonly kind: "expired" };

export type SplitResult =
  | WalletMoveRefusal
  | {
      readonly kind: "split";
      readonly moveId: string;
      readonly accountId: string;
      readonly createdAtMs: number;
      readonly handOff: WalletMovedHandOff;
    };
export type JoinResult =
  WalletMoveRefusal | { readonly kind: "joined"; readonly handOff: WalletMovedHandOff };
export type UndoResult =
  | WalletMoveRefusal
  | { readonly kind: "undone"; readonly accountId: string; readonly handOff: WalletMovedHandOff };

const invalid = (field: string, issue: string): WalletMoveRefusal => ({
  kind: "invalid",
  issues: [{ field, issue }],
});

const sameOwners = (a: readonly StoredOwner[], b: readonly StoredOwner[]) => {
  const key = (o: StoredOwner) => `${o.ownerAccountId}|${o.share}|${o.validFrom}|${o.validTo ?? ""}`;
  const left = a.map(key).sort();
  const right = b.map(key).sort();
  return left.length === right.length && left.every((k, i) => k === right[i]);
};

function changes(currency: string, from: string, to: string): AuditChange[] {
  return [{ field: `wallets.${currency}.account`, before: from, after: to, sensitive: false }];
}

async function enqueue(
  deps: Pick<AccountsDeps, "newId">,
  tx: AccountsTx,
  caller: Caller,
  handOff: Omit<WalletMovedHandOff, "kind" | "changeId" | "actorAccountId">,
): Promise<WalletMovedHandOff> {
  const full: WalletMovedHandOff = {
    kind: "wallet-moved",
    changeId: deps.newId(),
    actorAccountId: caller.accountId,
    ...handOff,
  };
  await tx.enqueueHandOff(caller.householdId, full, full.changeId);
  return full;
}

/** Locks the accounts in the order of their ids (two requests on one pair cannot cross) and answers them by id. */
async function lockBoth(tx: AccountsTx, householdId: string, ids: readonly [string, string]) {
  const rows = new Map<string, StoredAccount | null>();
  for (const id of [...ids].sort()) rows.set(id, await tx.lockAccount(householdId, id));
  return rows;
}

/** «Винести в окремий рахунок»: the wallet of `currency` of the account becomes an account of its own. */
export async function splitWallet(
  deps: Pick<AccountsDeps, "newId" | "now">,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  currency: string,
): Promise<SplitResult> {
  const { householdId } = caller;
  const account = await tx.lockAccount(householdId, accountId);
  if (!account) return { kind: "not-found" };
  if (account.status === "closed") return { kind: "closed" };
  const wallet = (await tx.subaccounts(householdId, accountId)).find((s) => s.currency === currency);
  if (!wallet) return { kind: "not-found" };
  const issue = splitIssue(account, wallet);
  if (issue === "not_current") return invalid("currency", issue);
  if (issue === "main_currency") return { kind: "main-currency" };
  if (await tx.mergePending(householdId, accountId)) return { kind: "postings-pending" };

  await tx.lockCreations(householdId);
  const owners = await tx.owners(householdId, accountId);
  const newId = deps.newId();
  await tx.insertAccount(householdId, {
    ...account,
    id: newId,
    name: splitAccountName(account.name, currency),
    cardExpiry: null,
    status: "active",
    closedOn: null,
    source: account.source,
    favourite: false,
    mergedInto: null,
  });
  // The wallet's money stays where the user put it: insertAccount writes the defaults (shown, in net worth), so an
  // account hidden or out of net worth would add the wallet to «Гроші разом» and net worth by the split alone.
  if (account.hidden || !account.inNetWorth)
    await tx.setDisplay(householdId, newId, {
      favourite: false,
      hidden: account.hidden,
      inNetWorth: account.inNetWorth,
    });
  await tx.moveSubaccount(householdId, wallet.id, newId, 0);
  for (const owner of owners) await tx.insertOwner(householdId, newId, owner);
  const move: StoredWalletMove = {
    id: deps.newId(),
    kind: "split",
    subaccountId: wallet.id,
    fromAccountId: accountId,
    fromPosition: wallet.position,
    toAccountId: newId,
    actorAccountId: caller.accountId,
    createdAtMs: deps.now(),
    undone: false,
  };
  await tx.insertWalletMove(householdId, move);
  const handOff = await enqueue(deps, tx, caller, {
    accountId: newId,
    fromAccountId: accountId,
    subaccountId: wallet.id,
    op: "split",
    changes: changes(currency, accountId, newId),
  });
  return { kind: "split", moveId: move.id, accountId: newId, createdAtMs: move.createdAtMs, handOff };
}

/** «Приєднати рахунок як гаманець»: `otherId`, an account with one currency, becomes a wallet of `accountId`. */
export async function joinAccount(
  deps: Pick<AccountsDeps, "newId" | "now" | "today">,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  otherId: string,
): Promise<JoinResult> {
  const { householdId } = caller;
  const targetId = accountId.toLowerCase();
  const joinedId = otherId.toLowerCase();
  if (targetId === joinedId) return invalid("accountId", "same_account");
  const rows = await lockBoth(tx, householdId, [targetId, joinedId]);
  const target = rows.get(targetId) ?? null;
  const joined = rows.get(joinedId) ?? null;
  if (!target) return { kind: "not-found" };
  if (target.status === "closed") return { kind: "closed" };
  // Another space's account answers as one that does not exist (П-6).
  if (!joined) return invalid("accountId", "not_found");
  if (joined.status === "closed") return { kind: "closed" };
  for (const id of [targetId, joinedId])
    if (await tx.mergePending(householdId, id)) return { kind: "postings-pending" };

  const targetWallets = await tx.subaccounts(householdId, targetId);
  const joinedWallets = await tx.subaccounts(householdId, joinedId);
  const found = joinIssues(
    { id: target.id, kind: target.kind, currencies: targetWallets.map((s) => s.currency) },
    { id: joined.id, kind: joined.kind, currencies: joinedWallets.map((s) => s.currency) },
    sameOwners(await tx.owners(householdId, targetId), await tx.owners(householdId, joinedId)),
  );
  if (found.length > 0) return { kind: "invalid", issues: found };
  const wallet = joinedWallets[0]!;
  const position = freePosition(targetWallets.map((s) => s.position));
  if (position === null) return invalid("accountId", "too_many");

  await tx.moveSubaccount(householdId, wallet.id, targetId, position);
  await tx.markMerged(householdId, joinedId, targetId, await deps.today(householdId));
  await tx.insertWalletMove(householdId, {
    id: deps.newId(),
    kind: "join",
    subaccountId: wallet.id,
    fromAccountId: joinedId,
    fromPosition: wallet.position,
    toAccountId: targetId,
    actorAccountId: caller.accountId,
    createdAtMs: deps.now(),
    undone: false,
  });
  const handOff = await enqueue(deps, tx, caller, {
    accountId: targetId,
    fromAccountId: joinedId,
    subaccountId: wallet.id,
    op: "join",
    changes: changes(wallet.currency, joinedId, targetId),
  });
  return { kind: "joined", handOff };
}

/** «Скасувати» a split within 7 days: the wallet goes back to its account, the account the split made is closed. */
export async function undoWalletMove(
  deps: Pick<AccountsDeps, "newId" | "now" | "today">,
  tx: AccountsTx,
  caller: Caller,
  moveId: string,
): Promise<UndoResult> {
  const { householdId } = caller;
  const move = await tx.lockWalletMove(householdId, moveId.toLowerCase());
  if (!move) return { kind: "not-found" };
  if (move.kind !== "split" || move.undone) return { kind: "not-undoable" };
  if (!undoable(move.createdAtMs, deps.now())) return { kind: "expired" };
  const rows = await lockBoth(tx, householdId, [move.fromAccountId, move.toAccountId]);
  const back = rows.get(move.fromAccountId) ?? null;
  const made = rows.get(move.toAccountId) ?? null;
  if (!back || !made) return { kind: "not-found" };
  if (back.status === "closed" || made.status === "closed") return { kind: "not-undoable" };
  for (const id of [move.fromAccountId, move.toAccountId])
    if (await tx.mergePending(householdId, id)) return { kind: "postings-pending" };

  const wallets = await tx.subaccounts(householdId, move.toAccountId);
  const wallet = wallets[0];
  // The new account must still be only this wallet; the old one must not hold its currency or be full.
  if (wallets.length !== 1 || wallet?.id !== move.subaccountId) return { kind: "not-undoable" };
  const backWallets = await tx.subaccounts(householdId, move.fromAccountId);
  if (backWallets.some((s) => s.currency === wallet.currency) || backWallets.length >= CURRENCIES_MAX)
    return { kind: "not-undoable" };
  const taken = backWallets.map((s) => s.position);
  const position = taken.includes(move.fromPosition) ? freePosition(taken) : move.fromPosition;
  if (position === null) return { kind: "not-undoable" };

  await tx.moveSubaccount(householdId, wallet.id, move.fromAccountId, position);
  await tx.markMerged(householdId, move.toAccountId, move.fromAccountId, await deps.today(householdId));
  await tx.markWalletMoveUndone(householdId, move.id);
  const handOff = await enqueue(deps, tx, caller, {
    accountId: move.fromAccountId,
    fromAccountId: move.toAccountId,
    subaccountId: wallet.id,
    op: "undo",
    changes: changes(wallet.currency, move.toAccountId, move.fromAccountId),
  });
  return { kind: "undone", accountId: move.fromAccountId, handOff };
}
