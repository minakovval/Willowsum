import { createHash } from "node:crypto";
import type { FileAccount, FileAccounts } from "../../file-parsers/index.ts";

/** IMP-08@main-flows FR 8: the ids of the accounts a batch makes; a leaf file, so review.ts and created-accounts.ts do not import each other. */

/** The key of the only account of a file that has no list of accounts. */
export const OWN_ACCOUNT = "own";

/**
 * The account's id: a name-based UUID of the batch, the file and what the account is in the file — the same for the same
 * decision, always. `key` names the account in `found` (the file's accounts as read now), but it is only its place there:
 * a re-reading may move it (issue #2368). So the id is made of how the account was found, its name, its currency and its
 * number among the equal ones. Accounts the file shows alike («…1234») have only their order to tell them apart, so
 * `name` — the one the person's «Створити рахунок» gives — is part of theirs: after a re-reading in another order the
 * rows never go to an account made under another name. A file with no list of accounts has one account, `own`.
 */
export function createdAccountId(
  batchId: string,
  fileId: string,
  key: string,
  found: FileAccounts | undefined,
  name?: string,
): string {
  return derivedId(`import-account:${batchId}:${fileId}:${identityOf(found, key, name)}`);
}

/** A name-based UUID: the same for the same name, always. */
export function derivedId(name: string): string {
  const h = createHash("sha256").update(name).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/** What tells the account `key` apart from the others; the key itself for `own` and for one the list does not have. */
function identityOf(found: FileAccounts | undefined, key: string, name?: string): string {
  const account = found?.accounts.find((a) => a.key === key);
  if (!found || !account) return key;
  // The name's first spelling names the account, and another order of rows gives another one: the case is not part of it.
  const of = (a: FileAccount) => JSON.stringify([found.source, a.name.toLowerCase(), a.currency]);
  const mine = of(account);
  const equal = found.accounts.filter((a) => of(a) === mine);
  const place = equal.indexOf(account);
  return JSON.stringify(equal.length > 1 && name !== undefined ? [mine, place, name] : [mine, place]);
}
