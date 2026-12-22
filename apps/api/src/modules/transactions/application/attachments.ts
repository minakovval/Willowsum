import type { Caller, TransactionsDeps, TransactionsTx } from "./transactions.ts";

/** «≤ 10 файлів на транзакцію» (BUD-13@import FR 4). */
export const ATTACHMENTS_MAX = 10;

export interface AttachmentLink {
  readonly fileId: string;
  readonly attachedAt: Date;
}

export interface AttachmentsTx {
  /** Serialises every change of the space's links until the transaction ends: the limit and a file's last link. */
  lockSpace(householdId: string): Promise<void>;
  /** The attachments of a transaction and of the copies merged into it, the oldest first, each file once. */
  list(householdId: string, transactionId: string): Promise<readonly AttachmentLink[]>;
  add(householdId: string, transactionId: string, fileId: string, accountId: string): Promise<void>;
  /** Takes the file off the transaction and off the copies merged into it; false — it was on none. */
  remove(householdId: string, transactionId: string, fileId: string): Promise<boolean>;
  /** Whether any transaction of the space has the file. */
  linked(householdId: string, fileId: string): Promise<boolean>;
}

export type AttachRefusal = "not-found" | "merged" | "closed" | "full";

type Deps = Pick<TransactionsDeps, "accounts" | "audit" | "newId">;

/** Whether the transaction takes changes of its attachments, as of its other attributes. */
async function changeable(
  deps: Pick<TransactionsDeps, "accounts">,
  tx: TransactionsTx,
  householdId: string,
  id: string,
): Promise<"ok" | "not-found" | "merged" | "closed"> {
  const row = await tx.find(householdId, id);
  if (!row) return "not-found";
  if (row.mergedInto !== null) return "merged";
  const holder = await deps.accounts.postingAccount(householdId, row.accountId);
  return holder?.status === "closed" ? "closed" : "ok";
}

/** Before a file is read at all: a transaction that cannot take one stores none. */
export async function attachable(
  deps: Pick<TransactionsDeps, "accounts">,
  tx: TransactionsTx,
  links: AttachmentsTx,
  householdId: string,
  id: string,
): Promise<"ok" | AttachRefusal> {
  const state = await changeable(deps, tx, householdId, id);
  if (state !== "ok") return state;
  return (await links.list(householdId, id)).length >= ATTACHMENTS_MAX ? "full" : "ok";
}

/** The audit entry of a link (BUD-13 «Аудит»): the file's id only, never its name. */
function audit(deps: Deps, caller: Caller, id: string, before: string | null, after: string | null) {
  return deps.audit.changed(
    caller.householdId,
    caller.accountId,
    id,
    "update",
    [{ field: "attachment", before, after, sensitive: false }],
    `transactions.attachment:${deps.newId()}`,
  );
}

/**
 * Links a stored file to the transaction, inside one transaction of the module: the space's lock, then the check of the
 * row and the count, so two uploads at once never pass 10. `stillStored` is asked under the lock, so a file whose last
 * link was just removed is not linked again. A file already there stays as it is (`already`).
 */
export async function attach(
  deps: Deps,
  tx: TransactionsTx,
  links: AttachmentsTx,
  caller: Caller,
  id: string,
  fileId: string,
  stillStored: () => Promise<boolean>,
): Promise<"attached" | "already" | "gone" | AttachRefusal> {
  await links.lockSpace(caller.householdId);
  const state = await changeable(deps, tx, caller.householdId, id);
  if (state !== "ok") return state;
  const present = await links.list(caller.householdId, id);
  if (present.some((l) => l.fileId === fileId)) return "already";
  if (present.length >= ATTACHMENTS_MAX) return "full";
  if (!(await stillStored())) return "gone";
  await links.add(caller.householdId, id, fileId, caller.accountId);
  await audit(deps, caller, id, null, fileId);
  return "attached";
}

/** Takes a file off the transaction; its bytes are removed separately, once nothing links them (`releaseUnused`). */
export async function detach(
  deps: Deps,
  tx: TransactionsTx,
  links: AttachmentsTx,
  caller: Caller,
  id: string,
  fileId: string,
): Promise<"removed" | "not-found" | "merged" | "closed"> {
  await links.lockSpace(caller.householdId);
  const state = await changeable(deps, tx, caller.householdId, id);
  if (state !== "ok") return state;
  if (!(await links.remove(caller.householdId, id, fileId))) return "not-found";
  await audit(deps, caller, id, fileId, null);
  return "removed";
}

/** Removes a file no transaction links, under the space's lock, so no link to it can appear meanwhile. */
export async function releaseUnused(
  links: AttachmentsTx,
  householdId: string,
  fileId: string,
  removeFile: () => Promise<void>,
): Promise<void> {
  await links.lockSpace(householdId);
  if (!(await links.linked(householdId, fileId))) await removeFile();
}
