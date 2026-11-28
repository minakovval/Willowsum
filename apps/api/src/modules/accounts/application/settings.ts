import {
  accountName,
  fieldsForKind,
  groupOf,
  kindChange,
  type AccountKind,
  type FieldIssue,
} from "../domain/index.ts";
import type { AccountsDeps, AccountsTx, Caller, StoredAccount } from "./accounts.ts";
import { AUDIT_MASK } from "../../audit/index.ts";
import { walletsWithTransactions } from "./currencies.ts";
import type { AuditChange, HandOff } from "./hand-off.ts";

/**
 * «Рахунок → Налаштування» → «Основне» (FIN-12@PoC FR 4–6, AC1, AC2, AC11, AC12; wave 2 row 13 b): renaming an account
 * and changing its kind within its group. In the accounts transaction with the account's row locked:
 *
 * 1. the change is checked against the account as it is — nothing is written for a refusal or for no change;
 * 2. «Кредит» ↔ «Кредитна картка» only without transactions, asked as removing a currency asks it
 *    (`walletsWithTransactions`, #290 item 3): no ledger entry in effect besides «Початковий залишок» on any of its
 *    currencies (an adjustment of «Оновити залишок» is a transaction, FR 14), and no transaction the journal does not
 *    hold yet («Очікує», or a hand-off not run);
 * 3. the account's name, kind and the kind's own fields;
 * 4. for a new credit kind, the hand-off job in the same transaction (ARC-04 FR 2, hand-off.ts): once it has
 *    committed, the liability takes the account's kind (`liabilities`, its own transaction and audit entry) — right
 *    away from the route, and from the worker if that fails;
 * 5. the audit entry with every changed field before and after, as a hand-off job of the same transaction
 *    (`settings-changed`): written once it has committed, right away or by the worker (ARC-04, #252 item 3).
 *
 * The ledger is never touched: the ledger type (asset or liability) is the group's, so the transactions and their
 * postings stay as they are (FR 6). A failure before the commit leaves the liability as it was (#238 item 1); the
 * hand-off takes the account's kind as it is when it runs, so the two always end up the same.
 */

export type SettingsResult =
  /** The hand-offs to run once the transaction has committed: the audit entry and, for a credit kind, the liability. */
  | { readonly kind: "updated"; readonly handOffs: readonly HandOff[] }
  | { readonly kind: "unchanged" }
  | { readonly kind: "not-found" }
  | { readonly kind: "closed" }
  /** A merge into the account not handed over yet (FIN-12 FR 12): a kind change waits for it. */
  | { readonly kind: "postings-pending" }
  | { readonly kind: "other-group" }
  | { readonly kind: "has-transactions" }
  | { readonly kind: "invalid"; readonly issues: readonly FieldIssue[] };

export interface SettingsInput {
  readonly name?: string | undefined;
  readonly kind?: AccountKind | undefined;
}

export async function updateAccountSettings(
  deps: Pick<AccountsDeps, "ledger" | "newId" | "walletUsage">,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  input: SettingsInput,
): Promise<SettingsResult> {
  const { householdId } = caller;
  const account = await tx.lockAccount(householdId, accountId);
  if (!account) return { kind: "not-found" };
  // «Закритий» is read-only except the display flags (FR 8).
  if (account.status === "closed") return { kind: "closed" };

  let name = account.name;
  if (input.name !== undefined) {
    const parsed = accountName(input.name);
    if (parsed === null) return { kind: "invalid", issues: [{ field: "name", issue: "invalid" }] };
    name = parsed;
  }

  let after: StoredAccount = { ...account, name };
  if (input.kind !== undefined) {
    // Security review pr781 N2: the merge's transactions are not all on the account yet.
    if (input.kind !== account.kind && (await tx.mergePending(householdId, accountId)))
      return { kind: "postings-pending" };
    const subaccounts = await tx.subaccounts(householdId, accountId);
    const change = kindChange(account.kind, input.kind, subaccounts.length);
    switch (change.kind) {
      case "same":
        break;
      case "other-group":
        return { kind: "other-group" };
      case "multi-currency":
        return { kind: "invalid", issues: [{ field: "kind", issue: "multi_currency" }] };
      case "credit": {
        if (await walletsWithTransactions(deps, tx, householdId, accountId, subaccounts))
          return { kind: "has-transactions" };
        // «Строк дії» is a card's (FR 4): a loan has none; the audit entry keeps the value dropped.
        after = {
          ...after,
          kind: change.to,
          cardExpiry: change.to === "credit-card" ? account.cardExpiry : null,
        };
        break;
      }
      case "cash":
        after = { ...after, kind: input.kind, ...fieldsForKind(input.kind, account) };
        break;
    }
  }

  const changes = SETTINGS_FIELDS.filter((field) => account[field] !== after[field]);
  if (changes.length === 0) return { kind: "unchanged" };
  await tx.updateSettings(householdId, after);
  const handOffs: HandOff[] = [];
  // A new credit kind: the liability follows once this commits (ARC-04 FR 2).
  if (after.kind !== account.kind && groupOf(after.kind) === "credit") {
    const handOff: HandOff = { kind: "credit-kind", accountId, actorAccountId: caller.accountId };
    await tx.enqueueHandOff(householdId, handOff, deps.newId());
    handOffs.push(handOff);
  }
  handOffs.push(
    await settingsHandOff(
      deps,
      tx,
      caller,
      accountId,
      changes.map((field) => ({ field, before: account[field], after: after[field], sensitive: false })),
    ),
  );
  return { kind: "updated", handOffs };
}

/**
 * The audit entry of «Основне» or «Реквізити» as a hand-off job of the accounts transaction (ARC-04 FR 2): a
 * sensitive value is masked here already, so the job's payload carries none.
 */
export async function settingsHandOff(
  deps: Pick<AccountsDeps, "newId">,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  changes: readonly AuditChange[],
): Promise<HandOff> {
  const handOff: HandOff = {
    kind: "settings-changed",
    accountId,
    actorAccountId: caller.accountId,
    changeId: deps.newId(),
    changes: changes.map((c) => ({
      ...c,
      before: c.sensitive && c.before !== null ? AUDIT_MASK : c.before,
      after: c.sensitive && c.after !== null ? AUDIT_MASK : c.after,
    })),
  };
  await tx.enqueueHandOff(caller.householdId, handOff, handOff.changeId);
  return handOff;
}

/** The fields «Основне» changes, as the audit entry names them. */
export const SETTINGS_FIELDS = [
  "name",
  "kind",
  "annualRate",
  "depositOpenedOn",
  "depositMaturesOn",
  "cardExpiry",
] as const satisfies readonly (keyof StoredAccount)[];
