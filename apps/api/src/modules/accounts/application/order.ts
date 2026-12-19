import { ACCOUNT_KINDS, groupOf, orderPlan, type AccountGroup } from "../domain/index.ts";
import type { AccountsDeps, AccountsTx, Caller } from "./accounts.ts";
import type { HandOff } from "./hand-off.ts";
import { settingsHandOff } from "./settings.ts";

/**
 * «Власний порядок» (FIN-12@accounts FR 3, AC1): the user's order of one group, kept on the server so every device lists
 * the same; a temporary sort of the page («Баланс», «Назва», «Тип») never calls this, so it never changes it. In the
 * accounts transaction under a lock of the space's reorders, so two reorders at once run one after the other and the
 * later one stands whole (never a mix of the two):
 *
 * 1. the request is checked against the group as it is now (domain/order.ts) — nothing is written for a refusal;
 * 2. the positions that move are written, and per account moved one audit entry with its position before and after as
 *    a hand-off job of the same transaction (`settings-changed`, ARC-04 FR 2), written once it has committed.
 *
 * Only the display order changes: no money, no state, nothing in another module. A closed account keeps its place in
 * the order (FIN-12@PoC FR 8 leaves display to the user on a closed account too).
 */

export type ReorderResult =
  | {
      readonly kind: "reordered";
      readonly accountIds: readonly string[];
      readonly handOffs: readonly HandOff[];
    }
  | { readonly kind: "invalid"; readonly issue: "duplicate" | "not_in_group" }
  | { readonly kind: "stale" };

export async function reorderAccounts(
  deps: Pick<AccountsDeps, "newId">,
  tx: AccountsTx,
  caller: Caller,
  group: AccountGroup,
  accountIds: readonly string[],
): Promise<ReorderResult> {
  await tx.lockOrder(caller.householdId);
  const kinds = ACCOUNT_KINDS.filter((k) => groupOf(k) === group);
  const current = await tx.groupOrder(caller.householdId, kinds);
  const plan = orderPlan(current, accountIds);
  if (plan.kind !== "plan") return plan;
  const handOffs: HandOff[] = [];
  if (plan.changes.length > 0) {
    await tx.setPositions(caller.householdId, plan.changes);
    for (const c of plan.changes)
      handOffs.push(
        await settingsHandOff(deps, tx, caller, c.id, [
          {
            field: "position",
            before: c.before === null ? null : String(c.before),
            after: String(c.after),
            sensitive: false,
          },
        ]),
      );
  }
  return { kind: "reordered", accountIds: accountIds.map((id) => id.toLowerCase()), handOffs };
}
