/**
 * IMP-15@main-flows FR 4 (owner decision 2026-12-18, issue #1616, «5. в»): the IBAN of an account in a file with several
 * accounts is compared with the IBAN saved on the Willowsum account; an account with none is compared with the IBAN
 * pinned to the saved import setting of that account. Only the last 4 characters ever cross the module border (the
 * business rule of IMP-05: an IBAN is shown and kept masked), so the comparison is on the tails. Pure.
 *
 * - `match` — the tails agree;
 * - `mismatch` — the file names an IBAN and the account (or, without one, its setting) names another: the import into
 *   that account is blocked exactly as the single-account check blocks it;
 * - `unknown` — nothing to compare (the file shows no IBAN, or neither the account nor the setting has one).
 */
export type IbanVerdict = "match" | "mismatch" | "unknown";

export interface AccountIbanTails {
  /** The last 4 characters of the IBAN saved on the account; null — none. */
  readonly own: string | null;
  /** The last 4 characters of the IBAN pinned to the account's saved import setting; null — none. */
  readonly pinned: string | null;
}

// The ellipsis arrives as «…» or, after the parser's NFKC tidying of a name, as three dots.
const TAIL = /^(?:…|\.\.\.)([A-Za-z0-9]{4})$/u;

/** The tail of a file account's name when the name is an IBAN or number shown as «…1234»; null — a plain name. */
export const tailOfName = (name: string): string | null => TAIL.exec(name)?.[1]?.toUpperCase() ?? null;

export function ibanVerdict(fileName: string, tails: AccountIbanTails | undefined): IbanVerdict {
  const file = tailOfName(fileName);
  const reference = tails?.own ?? tails?.pinned ?? null;
  if (file === null || reference === null) return "unknown";
  return reference.toUpperCase() === file ? "match" : "mismatch";
}
