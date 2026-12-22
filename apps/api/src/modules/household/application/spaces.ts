import {
  SPACE_REPORTING_CURRENCY,
  firstSpaceName,
  keyRef,
  SPACE_DEFAULT_TIME_ZONE,
  spaceTimeZone,
  type SpaceRole,
  type StoredKeyRotation,
  type StoredSpaceKey,
} from "../domain/index.ts";

/** Ports and use cases of spaces (ACC-01@PoC part c; ADR-0010). Adapters are wired in ../index.ts. */

export interface SpaceMembership {
  readonly householdId: string;
  readonly role: SpaceRole;
}

/** One transaction of the household schema, bound to the space it may create. */
export interface SpacesTx {
  /** Serialises this transaction with every other one for the same account until it ends. */
  lockAccount(accountId: string): Promise<void>;
  membershipOf(accountId: string): Promise<SpaceMembership | null>;
  insertSpace(space: {
    householdId: string;
    name: string;
    dataRegion: string;
    reportingCurrency: string;
    timeZone: string;
    encryptionKeyRef: string;
  }): Promise<void>;
  /** The space's owner person (ACC-08@PoC AC1): the Owner's name; the account is the login of that person. */
  insertOwnerPerson(person: {
    householdId: string;
    personId: string;
    name: string;
    accountId: string;
  }): Promise<void>;
  addMember(accountId: string, householdId: string, role: SpaceRole): Promise<void>;
  /** The space's `encryption_key_ref`, or null when the bound space has no record. */
  encryptionKeyRef(householdId: string): Promise<string | null>;
  /** The space's wrapped data key (ARC-06), or null when it has none. */
  spaceKey(householdId: string): Promise<StoredSpaceKey | null>;
  insertSpaceKey(householdId: string, key: StoredSpaceKey): Promise<void>;
  /** Sets the key reference only if it still is `expected`; true if it changed. */
  replaceKeyRef(householdId: string, expected: string, ref: string): Promise<boolean>;
  /** Replaces the wrap only if it is still of `fromVersion`; true if it changed. */
  rewrapSpaceKey(
    householdId: string,
    keyId: string,
    fromVersion: string,
    to: Pick<StoredSpaceKey, "masterKeyVersion" | "wrappedKey">,
  ): Promise<boolean>;
  deleteSpaceKey(householdId: string, keyId: string): Promise<void>;
  /** The replacement of the space's data key in progress, or null (NFR-01@PoC FR 3). */
  keyRotation(householdId: string): Promise<StoredKeyRotation | null>;
  insertKeyRotation(householdId: string, rotation: StoredKeyRotation): Promise<void>;
  /** Records a part of the space's data as sealed with the rotation's new key; false if that rotation is gone. */
  markRotationPart(householdId: string, newKeyId: string, part: string): Promise<boolean>;
  /** Replaces the key `oldKeyId` by `next` (not exposed) only if it still is the space's key; true if it changed. */
  replaceSpaceKey(householdId: string, oldKeyId: string, next: StoredSpaceKey): Promise<boolean>;
  deleteKeyRotation(householdId: string): Promise<void>;
  /** Locks the space's record until the transaction ends (a destroy against a provisioning, ADR-0012). */
  lockSpace(householdId: string): Promise<void>;
  /** Deletes the space's record and its login → space rows (the erasure, ADR-0013); returns the member accounts. */
  deleteSpace(householdId: string): Promise<string[]>;
}

export interface SpacesStore {
  /** A transaction bound to `householdId`, the id of a space that may be created in it. */
  inSpace<T>(householdId: string, work: (tx: SpacesTx) => Promise<T>): Promise<T>;
  /** The space an account works in: in PoC its one space (the earliest, should there be more). */
  membershipOf(accountId: string): Promise<SpaceMembership | null>;
  /** The ids of every space with a member (read outside any space, like the membership). */
  spaceIds(): Promise<string[]>;
  /** The shortest session idle timeout (minutes) of the spaces the account belongs to, or null without one. */
  idleTimeoutMinutes(accountId: string): Promise<number | null>;
}

/** Writes the space's audit entries (the household's own log, П-10). */
export interface SpaceAudit {
  spaceCreated(
    householdId: string,
    ownerAccountId: string,
    space: { name: string; dataRegion: string; reportingCurrency: string; timeZone: string },
  ): Promise<void>;
  /** The owner person's entry (П-10); the name is personal data, masked in the log. */
  personCreated(
    householdId: string,
    ownerAccountId: string,
    person: { id: string; name: string },
  ): Promise<void>;
}

export interface SpacesDeps {
  readonly store: SpacesStore;
  readonly audit: SpaceAudit;
  readonly newId: () => string;
  /** A new data key for the space, wrapped through the KMS (ARC-06 FR 1; `newSpaceKey`). */
  readonly newKey: (householdId: string) => Promise<StoredSpaceKey>;
  /** The data region of new spaces (ARC-03 FR 3: only the EU). */
  readonly dataRegion: string;
}

/**
 * The first space of an account (ACC-01 FR 7, ACC-08 FR 1): «Родина <Прізвище>» with the account as its Owner,
 * created only when the account belongs to no space. Idempotent under concurrent first sign-ins: the check and
 * the creation run under a lock per account, so at most one space is made. The space's data key is wrapped through
 * the KMS before the transaction and stored with the space (ARC-06 FR 1); without the KMS no space is made.
 */
export async function ensureFirstSpace(
  deps: SpacesDeps,
  owner: {
    readonly accountId: string;
    readonly displayName: string;
    /** The browser's IANA time zone (ACC-08@PoC AC6); a missing or invalid name gives UTC (AC7). */
    readonly timeZone?: string | null;
  },
): Promise<SpaceMembership & { readonly created: boolean }> {
  const existing = await deps.store.membershipOf(owner.accountId);
  if (existing) return { ...existing, created: false };
  const householdId = deps.newId();
  // ACC-06@PoC FR 2, AC1: EUR for any locale; the first sign-in has no step to choose it.
  const space = {
    name: firstSpaceName(owner.displayName),
    dataRegion: deps.dataRegion,
    reportingCurrency: SPACE_REPORTING_CURRENCY,
    timeZone: spaceTimeZone(owner.timeZone) ?? SPACE_DEFAULT_TIME_ZONE,
  };
  const person = {
    personId: deps.newId(),
    name:
      [...owner.displayName.normalize("NFC").trim()].slice(0, 200).join("") ||
      firstSpaceName(owner.displayName),
  };
  const key = await deps.newKey(householdId);
  const result = await deps.store.inSpace(householdId, async (tx) => {
    await tx.lockAccount(owner.accountId);
    const found = await tx.membershipOf(owner.accountId);
    if (found) return { ...found, created: false };
    await tx.insertSpace({
      householdId,
      ...space,
      encryptionKeyRef: keyRef.live(key.keyId),
    });
    await tx.insertSpaceKey(householdId, key);
    await tx.addMember(owner.accountId, householdId, "owner");
    await tx.insertOwnerPerson({ householdId, accountId: owner.accountId, ...person });
    return { householdId, role: "owner" as const, created: true };
  });
  if (result.created) {
    await deps.audit.spaceCreated(householdId, owner.accountId, space);
    await deps.audit.personCreated(householdId, owner.accountId, { id: person.personId, name: person.name });
  }
  return result;
}
