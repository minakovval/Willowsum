import type { FileAccounts, StatementChecks } from "../../file-parsers/index.ts";

/**
 * IMP-07@PoC FR 10 with IMP-15: which account of the old reading of a file is which of the new one. An account's key
 * (`a0`…) is only its place in the file, so it says nothing across readings: an account is told by how it was found,
 * its name or number as shown, and its currency. Only an exact one-to-one match counts — a choice carried to another
 * account would write money to the wrong one.
 */
export interface AccountMatch {
  /** Old key → new key, for the accounts matched one to one. */
  readonly keys: ReadonlyMap<string, string>;
  /** Every account of both readings is matched (IMP-15 FR 7: the confirmation of a wide file's accounts). */
  readonly all: boolean;
  /** Neither reading has a list of accounts and the file's currency is the same: its one account is the same. */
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
  if (!old || !now)
    return { keys: new Map(), all: false, own: !old && !now && before.currency === after.currency };
  const next = uniqueIdentities(now);
  const keys = new Map(
    [...uniqueIdentities(old)].flatMap(([id, key]) => {
      const to = next.get(id);
      return to === undefined ? [] : [[key, to] as const];
    }),
  );
  return { keys, all: keys.size === old.accounts.length && keys.size === now.accounts.length, own: false };
}
