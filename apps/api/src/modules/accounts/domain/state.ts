/**
 * The state of an account (FIN-12@accounts FR 10, FR 11; FIN-01@accounts FR 22 refers here): «Активний», «Прихований»
 * or «Закритий». Only the user's own actions make it — closing (FR 7, FR 8) and the «Приховати» switch of «Показ»
 * (FR 4) — so it is derived from those two stored facts and from nothing else: no age of the last transaction, no
 * «Неактивний» (FR 11). A closed account is «Закритий» whatever its display flags (they stay its own, FR 8).
 */
export const ACCOUNT_STATES = ["active", "hidden", "closed"] as const;
export type AccountState = (typeof ACCOUNT_STATES)[number];

export function accountState(account: {
  readonly status: "active" | "closed";
  readonly hidden: boolean;
}): AccountState {
  if (account.status === "closed") return "closed";
  return account.hidden ? "hidden" : "active";
}

/** The display flags of «Показ» (FIN-01@PoC FR 20; FIN-12@accounts FR 4, FR 10). */
export interface DisplayFlags {
  readonly favourite: boolean;
  readonly hidden: boolean;
  readonly inNetWorth: boolean;
}

/** One changed flag, for the audit entry: its field name in the API and the value before and after. */
export interface DisplayChange {
  readonly field: "favourite" | "hidden" | "includeInNetWorth";
  readonly before: boolean;
  readonly after: boolean;
}

/**
 * The flags after a change of «Показ»: a field the request does not name keeps its value. Returns the new flags and
 * only the fields whose value really changes — none means nothing is written (the same value again is no change).
 */
export function displayChange(
  current: DisplayFlags,
  request: {
    readonly favourite?: boolean | undefined;
    readonly hidden?: boolean | undefined;
    readonly includeInNetWorth?: boolean | undefined;
  },
): { readonly flags: DisplayFlags; readonly changes: readonly DisplayChange[] } {
  const flags: DisplayFlags = {
    favourite: request.favourite ?? current.favourite,
    hidden: request.hidden ?? current.hidden,
    inNetWorth: request.includeInNetWorth ?? current.inNetWorth,
  };
  const changes: DisplayChange[] = [];
  if (flags.favourite !== current.favourite)
    changes.push({ field: "favourite", before: current.favourite, after: flags.favourite });
  if (flags.hidden !== current.hidden)
    changes.push({ field: "hidden", before: current.hidden, after: flags.hidden });
  if (flags.inNetWorth !== current.inNetWorth)
    changes.push({ field: "includeInNetWorth", before: current.inNetWorth, after: flags.inNetWorth });
  return { flags, changes };
}

/**
 * Who counts where (FIN-12@accounts FR 10; FIN-01@PoC FR 18): a closed account in nothing current; a hidden one out of
 * «Гроші разом» and its group's header (it is not shown among the group's accounts), but in net worth unless
 * «Враховувати в net worth» is off — which takes any account, hidden or shown, out of net worth.
 */
export function countsInGroup(account: {
  readonly status: "active" | "closed";
  readonly hidden: boolean;
}): boolean {
  return account.status === "active" && !account.hidden;
}

export function countsInNetWorth(account: {
  readonly status: "active" | "closed";
  readonly inNetWorth: boolean;
}): boolean {
  return account.status === "active" && account.inNetWorth;
}
