import {
  SPACE_REPORTING_CURRENCY,
  firstSpaceName,
  keyRef,
  SPACE_DEFAULT_TIME_ZONE,
  SPACES_OWNED_MAX,
  spaceName,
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

export interface ListedSpace extends SpaceMembership {
  readonly name: string;
}

export interface NewSpace {
  readonly name: string;
  readonly dataRegion: string;
  readonly reportingCurrency: string;
  readonly timeZone: string;
}

/** One transaction of the household schema, bound to the space it may create. */
export interface SpacesTx {
  /** Serialises this transaction with every other one for the same account until it ends. */
  lockAccount(accountId: string): Promise<void>;
  /** Is a «clear all data» of the account's spaces requested and not finished (ACC-08@accounts FR 10)? */
  erasingAny(accountId: string): Promise<boolean>;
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
  /** How many spaces the account owns (ACC-08@accounts FR 4: the limit of 10). */
  ownedSpaceCount(accountId: string): Promise<number>;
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
  /**
   * The space an account works in: its earliest one, or — with `requested` — that space, only if the account belongs
   * to it (ACC-08@accounts FR 2, FR 7). Anything else, an id of no space or no id at all, is null.
   */
  membershipOf(accountId: string, requested?: string): Promise<SpaceMembership | null>;
  /** Every space the account belongs to, the earliest first, each name read under that space's row policy. */
  spacesOf(accountId: string): Promise<ListedSpace[]>;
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
  const prepared = await prepareSpace(deps, owner, firstSpaceName(owner.displayName));
  const result = await deps.store.inSpace(prepared.householdId, async (tx) => {
    await tx.lockAccount(owner.accountId);
    const found = await tx.membershipOf(owner.accountId);
    if (found) return { ...found, created: false };
    await insertOwnedSpace(tx, owner.accountId, prepared);
    return { householdId: prepared.householdId, role: "owner" as const, created: true };
  });
  if (result.created) await auditCreated(deps, owner.accountId, prepared);
  return result;
}

/** What a new space is made of, its data key wrapped through the KMS before the transaction (ARC-06 FR 1). */
async function prepareSpace(
  deps: SpacesDeps,
  owner: { readonly displayName: string; readonly timeZone?: string | null },
  name: string,
) {
  const householdId = deps.newId();
  // ACC-06@PoC FR 2, AC1: EUR for any locale; creating a space has no step to choose it.
  const space: NewSpace = {
    name,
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
  return { householdId, space, person, key: await deps.newKey(householdId) };
}

type PreparedSpace = Awaited<ReturnType<typeof prepareSpace>>;

/** The space with its key, the account as its one Owner and the owner person, all in the caller's transaction. */
async function insertOwnedSpace(tx: SpacesTx, accountId: string, prepared: PreparedSpace): Promise<void> {
  const { householdId, space, person, key } = prepared;
  await tx.insertSpace({ householdId, ...space, encryptionKeyRef: keyRef.live(key.keyId) });
  await tx.insertSpaceKey(householdId, key);
  await tx.addMember(accountId, householdId, "owner");
  await tx.insertOwnerPerson({ householdId, accountId, ...person });
}

async function auditCreated(deps: SpacesDeps, accountId: string, prepared: PreparedSpace): Promise<void> {
  const { householdId, space, person } = prepared;
  await deps.audit.spaceCreated(householdId, accountId, space);
  await deps.audit.personCreated(householdId, accountId, { id: person.personId, name: person.name });
}

export type CreateSpaceResult =
  | { readonly kind: "created"; readonly householdId: string; readonly space: NewSpace }
  | { readonly kind: "limit" }
  /** A «clear all data» of the account is not finished: a new space would be lost or survive it by surprise. */
  | { readonly kind: "clearing" }
  | { readonly kind: "invalid" };

/**
 * «Створити простір» (ACC-08@accounts FR 4): a new empty space with the account as its Owner, at most
 * `SPACES_OWNED_MAX` owned ones. The count and the creation run under the lock of the account, so two requests at
 * once cannot both take the last place.
 */
export async function createSpace(
  deps: SpacesDeps,
  owner: {
    readonly accountId: string;
    readonly displayName: string;
    readonly name: string;
    readonly timeZone?: string | null;
  },
): Promise<CreateSpaceResult> {
  const name = spaceName(owner.name);
  if (name === null) return { kind: "invalid" };
  const prepared = await prepareSpace(deps, owner, name);
  const created = await deps.store.inSpace(prepared.householdId, async (tx) => {
    await tx.lockAccount(owner.accountId);
    if (await tx.erasingAny(owner.accountId)) return "clearing";
    if ((await tx.ownedSpaceCount(owner.accountId)) >= SPACES_OWNED_MAX) return "limit";
    await insertOwnedSpace(tx, owner.accountId, prepared);
    // Before the change commits, as a rename: a failed audit write leaves no space without its entries, and a retry
    // with the same Idempotency-Key (abandoned on the error) does not make a second one.
    await auditCreated(deps, owner.accountId, prepared);
    return "created";
  });
  if (created !== "created") return { kind: created };
  return { kind: "created", householdId: prepared.householdId, space: prepared.space };
}
