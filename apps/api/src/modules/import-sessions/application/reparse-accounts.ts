import type { FileAccounts, StatementChecks } from "../../file-parsers/index.ts";

/**
 * IMP-07@PoC FR 10 with IMP-15: which account of the old reading of a file is which of the new one. An account's key
 * (`a0`…) is only its place in the file, so it says nothing across readings: an account is told by how it was found,
 * its name or number as shown, and its currency. Only an exact one-to-one match counts: else money goes to a wrong account.
 */
export interface AccountMatch {
  /** Old key → new key, for the accounts matched one to one. */
  readonly keys: ReadonlyMap<string, string>;
  /** Every account of both readings is matched (IMP-15 FR 7: the confirmation of a wide file's accounts). */
  readonly all: boolean;
  /**
   * Neither reading has a list of accounts: the file's one account is the same, unless a currency known before is now
   * another. A currency not told before and told now is no other account (ENG-08@engine FR 7).
   */
  readonly own: boolean;
}

/** The identities of the accounts that only one account of the reading has, each with that account's key. */
function uniqueIdentities(found: FileAccounts): Map<string, string> {
  const seen = new Map<string, string | null>();
  for (const a of found.accounts) {
    const id = JSON.stringify([found.source, a.name, a.currency]);
    seen.set(id, seen.has(id) ? null : a.key);
  }
  return new Map([...seen].flatMap(([id, key]) => (key === null ? [] : [[id, key] as const])));
}

export function matchAccounts(before: StatementChecks, after: StatementChecks): AccountMatch {
  const [old, now] = [before.accounts, after.accounts];
  if (!old || !now) {
    // The new engine tells the currency only once the amounts are read: before an answer about a row there is none.
    // No currency because the file has several is not one that was not told. The reading used today keeps its rule.
    const untold =
      before.engine !== undefined && before.currency === null && (before.currencies?.length ?? 0) < 2;
    const currency = untold || before.currency === after.currency;
    return { keys: new Map(), all: false, own: !old && !now && currency };
  }
  const next = uniqueIdentities(now);
  const keys = new Map(
    [...uniqueIdentities(old)].flatMap(([id, key]) => {
      const to = next.get(id);
      return to === undefined ? [] : [[key, to] as const];
    }),
  );
  return { keys, all: keys.size === old.accounts.length && keys.size === now.accounts.length, own: false };
}
