import { displayChange } from "../domain/index.ts";
import type { AccountsDeps, AccountsTx, Caller } from "./accounts.ts";
import type { HandOff } from "./hand-off.ts";
import { settingsHandOff } from "./settings.ts";

/**
 * «Показ» of an account: «Обране» (FIN-01@PoC FR 20; owner decision 2026-11-16, item 2а), «Приховати» and «Враховувати
 * в net worth» (FIN-12@accounts FR 4, FR 10). Each is a display flag the user alone sets (FR 11: no automatic state), so
 * a closed account changes them too (FIN-12@PoC FR 8: «доступний лише для читання, крім прапорців показу»). In the
 * accounts transaction with the account's row locked, so two changes at once are applied one after the other and
 * neither is lost:
 *
 * 1. a field the request does not name keeps its value; the same values again write nothing and have no audit entry;
 * 2. otherwise the flags, and one audit entry with each changed field before and after as a hand-off job of the same
 *    transaction (`settings-changed`, ARC-04 FR 2): written once it has committed, right away or by the worker.
 *
 * The ledger and the other modules are never touched: hiding moves no money and deletes no transaction (FIN-12 business
 * rules).
 */

export type DisplayResult =
  | { readonly kind: "updated"; readonly handOff: HandOff }
  | { readonly kind: "unchanged" }
  | { readonly kind: "not-found" };

export interface DisplayInput {
  readonly favourite?: boolean | undefined;
  readonly hidden?: boolean | undefined;
  readonly includeInNetWorth?: boolean | undefined;
}

export async function updateAccountDisplay(
  deps: Pick<AccountsDeps, "newId">,
  tx: AccountsTx,
  caller: Caller,
  accountId: string,
  input: DisplayInput,
): Promise<DisplayResult> {
  const account = await tx.lockAccount(caller.householdId, accountId);
  if (!account) return { kind: "not-found" };
  const { flags, changes } = displayChange(account, input);
  if (changes.length === 0) return { kind: "unchanged" };
  await tx.setDisplay(caller.householdId, accountId, flags);
  const handOff = await settingsHandOff(
    deps,
    tx,
    caller,
    accountId,
    changes.map((c) => ({
      field: c.field,
      before: String(c.before),
      after: String(c.after),
      sensitive: false,
    })),
  );
  return { kind: "updated", handOff };
}
