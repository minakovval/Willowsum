// The server draft of an unsaved form (ACC-04@accounts FR 3): one per space, account and form key, sealed with the
// space's key, bound to its author and form, gone 7 days after its last save. No audit entry: the owner's exception from П-10.
import { createHash } from "node:crypto";
import { DRAFT_TTL_MS } from "../domain/index.ts";

/** Whose draft: the session's space and account, never taken from the request. */
export interface DraftAuthor {
  readonly householdId: string;
  readonly accountId: string;
}

export interface DraftStamp {
  readonly formKey: string;
  readonly savedAt: Date;
  readonly expiresAt: Date;
}

/** The drafts table inside one transaction of the author's space. Every call is bound to the author. */
export interface DraftsTx {
  /** Serialises the saves of one author, so the limit holds under concurrent saves. */
  lockAuthor(author: DraftAuthor): Promise<void>;
  upsert(author: DraftAuthor, stamp: DraftStamp, sealed: Buffer): Promise<void>;
  /** Removes the author's expired drafts. */
  removeExpired(author: DraftAuthor, now: Date): Promise<void>;
  /** The author's drafts of other forms. */
  countOthers(author: DraftAuthor, formKey: string): Promise<number>;
  find(author: DraftAuthor, formKey: string, now: Date): Promise<(DraftStamp & { sealed: Buffer }) | null>;
  list(author: DraftAuthor, now: Date): Promise<DraftStamp[]>;
  /** False when the author has no live draft of the form. */
  remove(author: DraftAuthor, formKey: string, now: Date): Promise<boolean>;
}

export interface DraftSeal {
  sealBytes(householdId: string, purpose: string, plaintext: Uint8Array): Promise<Buffer>;
  openBytes(householdId: string, purpose: string, sealed: Uint8Array): Promise<Buffer>;
}

/** What a draft is sealed for: moved to another author's or form's row, it does not open. */
export function draftPurpose(accountId: string, formKey: string): string {
  return `draft:${createHash("sha256").update(`${accountId}|${formKey}`).digest("hex")}`;
}

/** Sealed before the transaction: the key is read in a transaction of its own. */
export function sealDraft(
  seal: DraftSeal,
  author: DraftAuthor,
  formKey: string,
  json: string,
): Promise<Buffer> {
  return seal.sealBytes(
    author.householdId,
    draftPurpose(author.accountId, formKey),
    Buffer.from(json, "utf8"),
  );
}

/** Null when the author already has `max` live drafts of other forms (NFR-15 FR 17): nothing is stored or removed. */
export async function saveDraft(
  tx: DraftsTx,
  author: DraftAuthor,
  formKey: string,
  sealed: Buffer,
  now: number,
  max: number,
): Promise<DraftStamp | null> {
  const stamp = { formKey, savedAt: new Date(now), expiresAt: new Date(now + DRAFT_TTL_MS) };
  await tx.lockAuthor(author);
  await tx.removeExpired(author, stamp.savedAt);
  if ((await tx.countOthers(author, formKey)) >= max) return null;
  await tx.upsert(author, stamp, sealed);
  return stamp;
}

export async function openDraft(
  seal: DraftSeal,
  author: DraftAuthor,
  formKey: string,
  sealed: Buffer,
): Promise<Record<string, unknown>> {
  const bytes = await seal.openBytes(author.householdId, draftPurpose(author.accountId, formKey), sealed);
  return JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
}
