import { spaceIdleMinutes, spaceName, spaceTimeZone } from "../domain/index.ts";

/**
 * The space's settings (ACC-08@PoC FR 2, FR 5): its name for the profile, and renaming by its Owner. The caller's
 * space comes from the session (П-5); the transaction is bound to it, so another space is never read or changed.
 */

export interface SpaceSettings {
  readonly name: string;
  readonly dataRegion: string;
  /** ACC-06@PoC FR 1: the space's reporting currency (EUR in this release); renaming never changes it. */
  readonly reportingCurrency: string;
  /** ACC-08@PoC FR 5: the space's IANA time zone; «сьогодні» of the space is counted in it. */
  readonly timeZone: string;
  /** ACC-04@accounts FR 7: minutes without a user action after which a web session of the space's user ends. */
  readonly idleTimeoutMinutes: number;
}

/** One transaction of the household schema, bound to the caller's space. */
export interface SpaceSettingsTx {
  /** The bound space's settings, locked until the transaction ends; null when the space has no record. */
  lockSettings(householdId: string): Promise<SpaceSettings | null>;
  settings(householdId: string): Promise<SpaceSettings | null>;
  setName(householdId: string, name: string): Promise<void>;
  setTimeZone(householdId: string, timeZone: string): Promise<void>;
  setIdleTimeout(householdId: string, minutes: number): Promise<void>;
}

/** The household's own audit log (П-10): who renamed the space, from what to what. */
export interface SpaceRenameAudit {
  spaceRenamed(householdId: string, accountId: string, before: string, after: string): Promise<void>;
  /** ACC-08@PoC AC8: the old and the new time zone. */
  spaceTimeZoneChanged(householdId: string, accountId: string, before: string, after: string): Promise<void>;
  /** ACC-04@accounts FR 7: the old and the new idle timeout in minutes. */
  spaceIdleTimeoutChanged(
    householdId: string,
    accountId: string,
    before: number,
    after: number,
  ): Promise<void>;
}

export type RenameResult =
  | { readonly kind: "renamed"; readonly settings: SpaceSettings }
  | { readonly kind: "invalid" }
  | { readonly kind: "not-found" };

/**
 * Renames the caller's space (ACC-08@PoC FR 5, AC5): 1–60 characters, uniqueness not required; an invalid name
 * changes nothing. The audit entry with the old and the new name is written inside the transaction, before the
 * change commits: a failed audit write rolls the rename back, so no rename is ever left without its entry. The same
 * name again changes nothing and writes no entry.
 */
export async function renameSpace(
  tx: SpaceSettingsTx,
  audit: SpaceRenameAudit,
  caller: { readonly householdId: string; readonly accountId: string },
  requested: string,
): Promise<RenameResult> {
  const name = spaceName(requested);
  if (name === null) return { kind: "invalid" };
  const current = await tx.lockSettings(caller.householdId);
  if (!current) return { kind: "not-found" };
  if (current.name === name) return { kind: "renamed", settings: current };
  await tx.setName(caller.householdId, name);
  await audit.spaceRenamed(caller.householdId, caller.accountId, current.name, name);
  return { kind: "renamed", settings: { ...current, name } };
}

/**
 * Changes the time zone of the caller's space (ACC-08@PoC FR 5, AC8, AC9), forward only: nothing stored is touched —
 * dates without a time stay as they are, past periods are not recounted — only «сьогодні» of the space is counted in
 * the new zone from now on. A name that is not in the IANA database changes nothing and writes no entry. The entry
 * with the old and the new zone is written before the change commits (a failed write rolls it back); the same zone
 * again changes nothing and writes no entry.
 */
export async function changeSpaceTimeZone(
  tx: SpaceSettingsTx,
  audit: SpaceRenameAudit,
  caller: { readonly householdId: string; readonly accountId: string },
  requested: string,
): Promise<RenameResult> {
  const timeZone = spaceTimeZone(requested);
  if (timeZone === null) return { kind: "invalid" };
  const current = await tx.lockSettings(caller.householdId);
  if (!current) return { kind: "not-found" };
  if (current.timeZone === timeZone) return { kind: "renamed", settings: current };
  await tx.setTimeZone(caller.householdId, timeZone);
  await audit.spaceTimeZoneChanged(caller.householdId, caller.accountId, current.timeZone, timeZone);
  return { kind: "renamed", settings: { ...current, timeZone } };
}

/**
 * Changes the session idle timeout of the caller's space (ACC-04@accounts FR 7, AC8): whole minutes within 5–60, else
 * nothing changes. It applies at the next check of every session of the space's users (EC2). The entry with the old and
 * the new value is written before the change commits; the same value again changes nothing and writes no entry.
 */
export async function changeSpaceIdleTimeout(
  tx: SpaceSettingsTx,
  audit: SpaceRenameAudit,
  caller: { readonly householdId: string; readonly accountId: string },
  requested: number,
): Promise<RenameResult> {
  const minutes = spaceIdleMinutes(requested);
  if (minutes === null) return { kind: "invalid" };
  const current = await tx.lockSettings(caller.householdId);
  if (!current) return { kind: "not-found" };
  if (current.idleTimeoutMinutes === minutes) return { kind: "renamed", settings: current };
  await tx.setIdleTimeout(caller.householdId, minutes);
  await audit.spaceIdleTimeoutChanged(
    caller.householdId,
    caller.accountId,
    current.idleTimeoutMinutes,
    minutes,
  );
  return { kind: "renamed", settings: { ...current, idleTimeoutMinutes: minutes } };
}
