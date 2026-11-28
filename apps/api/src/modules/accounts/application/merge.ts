import { Money } from "@willowsum/domain-kernel";
import { mergePlan, type MergeSide, type OpeningChoice } from "../domain/index.ts";
import type { AccountsDeps, AccountsTx, Caller, StoredAccount, StoredSubaccount } from "./accounts.ts";
import { adjustmentOf, liveAdjustment } from "./adjustments.ts";
import type { HandOffMove, MergedHandOff } from "./hand-off.ts";
import { finishPending, type ManageRefusal } from "./manage.ts";

/**
 * Entries a merge moves: the opening balance and the adjustment (this module's), and the transactions module's events.
 * Any other entry in effect on the merged account (a transfer, a closing's transfer, an asset's or a mortgage's event)
 * would stay on its ledger account, so such an account is not merged (lead decision 2026-11-28; a transfer's mark is
 * removed first).
 */
const MOVED_EVENTS = [
  "opening-balance",
  "balance-adjustment",
  "transaction",
  "fx-transaction",
  "legs",
] as const;

export type MergeResult =
  | ManageRefusal
  | { readonly kind: "opening-choice-required" }
  /** `handOff` null — the account was merged into this one already (a repeated request; nothing written). */
  | { readonly kind: "merged"; readonly handOff: MergedHandOff | null };

const invalid = (field: string, issue: string): ManageRefusal => ({
  kind: "invalid",
  issues: [{ field, issue }],
});

async function openingOf(deps: Pick<AccountsDeps, "ledger">, householdId: string, s: StoredSubaccount) {
  const [entry] = await deps.ledger.liveEntries(
    householdId,
    { module: "accounts", id: s.id },
    "opening-balance",
  );
  return entry ? adjustmentOf(entry, s) : null;
}

/**
 * «Об'єднати з іншим рахунком» (FIN-12@PoC FR 12, AC8, EC2): `mergeAccountId` merged into `accountId`, which is kept.
 * Both rows are locked in the order of their ids (with their money locks), so two merges of one pair — a double submit
 * — run one after the other and the second finds the account merged already. In this accounts transaction: the merged
 * account is closed pointing at the kept one, and the hand-off enqueued; the transactions, the journal and the audit
 * entry follow it (ARC-04, `applyMerged`).
 */
export async function mergeAccounts(
  deps: AccountsDeps,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  input: { readonly mergeAccountId: string; readonly openingBalance: OpeningChoice | null },
): Promise<MergeResult> {
  const { householdId } = caller;
  const keptId = accountId.toLowerCase();
  const mergedId = input.mergeAccountId.toLowerCase();
  if (keptId === mergedId) return invalid("mergeAccountId", "same_account");
  const [first, second] = keptId < mergedId ? [keptId, mergedId] : [mergedId, keptId];
  const rows = new Map<string, StoredAccount | null>([
    [first, await tx.lockAccount(householdId, first)],
    [second, await tx.lockAccount(householdId, second)],
  ]);
  const kept = rows.get(keptId) ?? null;
  const merged = rows.get(mergedId) ?? null;
  if (!kept) return { kind: "not-found" };
  if (kept.status === "closed") return { kind: "closed" };
  // Another space's account answers as one that does not exist (П-6): nothing about it is told.
  if (!merged) return invalid("mergeAccountId", "not_found");
  if (merged.mergedInto === keptId) return { kind: "merged", handOff: null };

  await finishPending(deps, tx, householdId, keptId);
  await finishPending(deps, tx, householdId, mergedId);
  const keptSubs = await tx.subaccounts(householdId, keptId);
  const mergedSubs = await tx.subaccounts(householdId, mergedId);
  const sideOf = async (a: StoredAccount, subs: readonly StoredSubaccount[]): Promise<MergeSide> => ({
    id: a.id,
    kind: a.kind,
    source: a.source,
    status: a.status,
    currencies: await Promise.all(
      subs.map(async (s) => ({
        currency: s.currency,
        opening: (await openingOf(deps, householdId, s))?.amount ?? Money.zero(s.currency),
        date: s.balanceDate,
      })),
    ),
  });
  const keptSide = await sideOf(kept, keptSubs);
  const mergedSide = await sideOf(merged, mergedSubs);
  const plan = mergePlan(keptSide, mergedSide, input.openingBalance);
  if (plan.kind === "opening-choice-required") return plan;
  if (plan.kind === "invalid") return invalid(plan.field, plan.issue);
  for (const m of mergedSubs)
    if (await deps.ledger.hasLiveEntries(householdId, m.ledgerAccountId, MOVED_EVENTS))
      return invalid("mergeAccountId", "other_entries");

  const today = deps.today();
  const moves: HandOffMove[] = [];
  const subaccounts: MergedHandOff["subaccounts"][number][] = [];
  const openings: MergedHandOff["openings"][number][] = [];
  for (const o of plan.openings) {
    const k = keptSubs.find((s) => s.currency === o.currency)!;
    const m = mergedSubs.find((s) => s.currency === o.currency)!;
    subaccounts.push({ currency: o.currency, from: m.id, to: k.id });
    const ko = await openingOf(deps, householdId, k);
    const mo = await openingOf(deps, householdId, m);
    const before = ko?.amount ?? Money.zero(o.currency);
    openings.push({
      currency: o.currency,
      before: before.toDecimalString(),
      after: o.opening.toDecimalString(),
    });
    const at = { subaccountId: k.id, currency: o.currency, ledgerAccountId: k.ledgerAccountId, date: o.date };
    if (!before.equals(o.opening) || (ko && ko.date !== o.date)) {
      if (o.opening.isZero()) {
        if (ko) moves.push({ op: "opening", ...at, plan: { kind: "reverse", entryId: ko.entryId } });
      } else {
        const amount = o.opening.toDecimalString();
        moves.push({
          op: "opening",
          ...at,
          plan: ko ? { kind: "correct", entryId: ko.entryId, amount } : { kind: "post", amount },
        });
      }
    }
    if (mo)
      moves.push({
        op: "opening",
        subaccountId: m.id,
        currency: o.currency,
        ledgerAccountId: m.ledgerAccountId,
        date: mo.date,
        plan: { kind: "reverse", entryId: mo.entryId },
      });
    // «Оновити залишок» of the merged account: added to the kept one's (one adjustment per subaccount, FR 14).
    const madj = await liveAdjustment(deps, householdId, m);
    if (madj) {
      const kadj = await liveAdjustment(deps, householdId, k);
      const amount = (kadj ? kadj.amount.plus(madj.amount) : madj.amount).toDecimalString();
      moves.push({
        op: "adjust",
        subaccountId: k.id,
        currency: o.currency,
        ledgerAccountId: k.ledgerAccountId,
        date: today,
        plan: kadj ? { kind: "correct", entryId: kadj.entryId, amount } : { kind: "post", amount },
        before: kadj && { entryId: kadj.entryId, amount: kadj.amount.toDecimalString(), date: kadj.date },
      });
      moves.push({
        op: "adjust",
        subaccountId: m.id,
        currency: o.currency,
        ledgerAccountId: m.ledgerAccountId,
        date: today,
        plan: { kind: "reverse", entryId: madj.entryId },
        before: { entryId: madj.entryId, amount: madj.amount.toDecimalString(), date: madj.date },
      });
    }
  }

  await tx.markMerged(householdId, mergedId, keptId, today);
  const handOff: MergedHandOff = {
    kind: "merged",
    accountId: keptId,
    mergedAccountId: mergedId,
    actorAccountId: caller.accountId,
    changeId: deps.newId(),
    subaccounts,
    moves,
    choice: input.openingBalance,
    openings,
  };
  await tx.enqueueHandOff(householdId, handOff, handOff.changeId);
  return { kind: "merged", handOff };
}
