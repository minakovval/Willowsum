import { createHash } from "node:crypto";

/** IMP-08@main-flows FR 8: the ids of the accounts a batch makes; a leaf file, so review.ts and created-accounts.ts do not import each other. */

/** The key of the only account of a file that has no list of accounts. */
export const OWN_ACCOUNT = "own";

/** The account's id: a name-based UUID of the batch, the file and the key — the same for the same decision, always. */
export function createdAccountId(batchId: string, fileId: string, key: string): string {
  const h = createHash("sha256").update(`import-account:${batchId}:${fileId}:${key}`).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}
