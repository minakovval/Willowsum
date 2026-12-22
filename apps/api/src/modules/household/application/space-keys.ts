import { createCipheriv, createDecipheriv, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isFixedLabelVersion, type KeyManagement } from "../../../platform/adapters/kms/index.ts";
import { keyRef, SpaceKeyError, type StoredSpaceKey } from "../domain/index.ts";
import type { SpacesStore, SpacesTx } from "./spaces.ts";

/**
 * Keys of spaces (ARC-06@PoC FR 1, FR 2, FR 3, FR 5; ADR-0012): envelope encryption. A space's 256-bit data key is
 * made when the space is, wrapped by the master key through the KMS port and stored only as that wrap. Sensitive
 * fields are sealed with it (AES-256-GCM, bound to their space and field). The daily task rewraps keys after a master
 * key rotation; destroying a key leaves the space's sealed values unreadable. Keys are never logged or cached.
 */

export interface SpaceKeyAudit {
  /** A space made before keys existed got its key (the space's own log). */
  keyProvisioned(householdId: string, keyId: string, before: string, after: string): Promise<void>;
  /** A space's key was rewrapped by a newer master key version (the space's own log; the data key is unchanged). */
  keyRewrapped(householdId: string, keyId: string, before: string, after: string): Promise<void>;
  /**
   * A space's key was destroyed (the platform log: the space's own log goes with the space). `id` is the key's id,
   * or the space's id for a space destroyed before it ever had a key.
   */
  keyDestroyed(id: string): Promise<void>;
  /**
   * NFR-01@PoC FR 3: the space's data key was replaced by a new one and its values sealed again with it; the old key is
   * retired (its wrap deleted). The space's own log: the new key made, the old one gone.
   */
  keyReplaced(householdId: string, oldKeyId: string, newKeyId: string): Promise<void>;
  /** NFR-01@PoC FR 3: an unfinished replacement was undone; its new key is discarded (the space's own log). */
  keyRotationAborted(householdId: string, newKeyId: string): Promise<void>;
}

export interface SpaceKeysDeps {
  readonly store: SpacesStore;
  readonly kms: KeyManagement;
  readonly audit: SpaceKeyAudit;
}

export interface RewrapResult {
  /** Keys moved to the current master key version. */
  readonly rewrapped: number;
  /** Spaces that had no key yet (`pending:`) and got one. */
  readonly provisioned: number;
  /** Spaces whose key could not be rewrapped or made this run (the next run tries again). */
  readonly failed: number;
}

const SEAL_PREFIX = "ws1.";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const FIELD_RE = /^[a-z][A-Za-z0-9_.]{0,62}$/;
const SEALED_RE = /^ws1\.[A-Za-z0-9_-]{38,}$/;
/** The longest value one field may seal (characters). */
export const SEAL_MAX_LENGTH = 4096;

/** A new data key for a space, wrapped through the KMS; the key itself is wiped once wrapped. */
export async function newSpaceKey(kms: KeyManagement, householdId: string): Promise<StoredSpaceKey> {
  const dataKey = randomBytes(32);
  try {
    const wrapped = await kms.wrap(dataKey, { space: householdId });
    return {
      keyId: randomUUID(),
      masterKeyVersion: wrapped.masterKeyVersion,
      wrappedKey: Buffer.from(wrapped.ciphertext).toString("base64url"),
      // NFR-01@PoC FR 3: a key wrapped by the fixed-label test key is replaced by the data-key rotation.
      exposed: isFixedLabelVersion(wrapped.masterKeyVersion),
    };
  } finally {
    dataKey.fill(0);
  }
}

/**
 * The data key of a stored wrap, as a Buffer over the very bytes the KMS returned (no copy), so the caller's
 * `fill(0)` wipes them.
 */
export async function unwrapStored(
  kms: KeyManagement,
  householdId: string,
  key: StoredSpaceKey,
): Promise<Buffer> {
  const bytes = await kms.unwrap(
    { masterKeyVersion: key.masterKeyVersion, ciphertext: Buffer.from(key.wrappedKey, "base64url") },
    { space: householdId },
  );
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
}

function aad(householdId: string, field: string): Buffer {
  return Buffer.from(`household:${householdId}|field:${field}`, "utf8");
}

export function checkField(field: string): void {
  if (!FIELD_RE.test(field)) throw new Error("A sealed field is named like an audit field (camelCase, ≤ 63)");
}

async function withDataKey<T>(
  deps: SpaceKeysDeps,
  householdId: string,
  work: (key: Buffer) => T,
): Promise<T> {
  const { ref, key, rotating } = await deps.store.inSpace(householdId, async (tx) => ({
    ref: await tx.encryptionKeyRef(householdId),
    key: await tx.spaceKey(householdId),
    rotating: (await tx.keyRotation(householdId)) !== null,
  }));
  // NFR-01@PoC FR 3: while the space's data key is being replaced, its values are under two keys; nothing is sealed
  // (it would be under the old one) or opened until the rotation is done (kms:rotate-data-keys, run again).
  if (rotating) throw new SpaceKeyError("SPACE_KEY_ROTATING");
  if (!key)
    throw new SpaceKeyError(
      ref?.startsWith(keyRef.destroyedPrefix) ? "SPACE_KEY_DESTROYED" : "SPACE_KEY_MISSING",
    );
  const dataKey = await unwrapStored(deps.kms, householdId, key);
  try {
    return work(dataKey);
  } finally {
    dataKey.fill(0);
  }
}

/** ARC-06 FR 2: a sensitive value sealed with its space's key, bound to the space and the field. */
export async function sealField(
  deps: SpaceKeysDeps,
  householdId: string,
  field: string,
  plaintext: string,
): Promise<string> {
  checkField(field);
  if (plaintext.length > SEAL_MAX_LENGTH)
    throw new Error(`A sealed value is at most ${SEAL_MAX_LENGTH} characters`);
  return withDataKey(deps, householdId, (key) => encryptField(key, householdId, field, plaintext));
}

/**
 * `sealField` for many values of one field with one unwrap of the key (an import's rows, IMP-01@import FR 24): each value
 * sealed on its own, in the order given. None — the key is not read.
 */
export async function sealFields(
  deps: SpaceKeysDeps,
  householdId: string,
  field: string,
  plaintexts: readonly string[],
): Promise<string[]> {
  checkField(field);
  if (plaintexts.some((p) => p.length > SEAL_MAX_LENGTH))
    throw new Error(`A sealed value is at most ${SEAL_MAX_LENGTH} characters`);
  if (plaintexts.length === 0) return [];
  return withDataKey(deps, householdId, (key) =>
    plaintexts.map((p) => encryptField(key, householdId, field, p)),
  );
}

/** A value sealed with `key` for the space and field (`ws1.…`); the caller checked the field and the length. */
export function encryptField(key: Uint8Array, householdId: string, field: string, plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(householdId, field));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return SEAL_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** The value `sealField` sealed for this space and field; anything else is `SEALED_VALUE_INVALID`. */
export async function openField(
  deps: SpaceKeysDeps,
  householdId: string,
  field: string,
  sealed: string,
): Promise<string> {
  checkField(field);
  const bytes = sealedBytes(sealed);
  return withDataKey(deps, householdId, (key) => decryptField(key, householdId, field, bytes));
}

export function sealedBytes(sealed: string): Buffer {
  if (typeof sealed !== "string" || !SEALED_RE.test(sealed)) throw new SpaceKeyError("SEALED_VALUE_INVALID");
  const bytes = Buffer.from(sealed.slice(SEAL_PREFIX.length), "base64url");
  if (bytes.length < IV_BYTES + TAG_BYTES) throw new SpaceKeyError("SEALED_VALUE_INVALID");
  return bytes;
}

/** Any failure — a wrong key, space or field, a key of the wrong length, a changed byte — is `SEALED_VALUE_INVALID`. */
export function decryptField(key: Uint8Array, householdId: string, field: string, bytes: Buffer): string {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, IV_BYTES));
    decipher.setAAD(aad(householdId, field));
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    throw new SpaceKeyError("SEALED_VALUE_INVALID");
  }
}

/**
 * The opener of one sealed field of one space, for an isolated worker (ARC-06 FR 2; IMP-06 FR 1, wave 2 row 41 part 3):
 * the space's data key in a fresh `ArrayBuffer` of its own, with the space and the field it opens. It is structured-clone
 * data: the caller moves `key` into the worker (`transferList`), which detaches it in the calling thread, and wipes it
 * (`wipeFieldOpener`) on any path where it was not moved. The value it opens exists only where it is used. Never log it.
 */
export interface FieldOpener {
  readonly householdId: string;
  readonly field: string;
  readonly key: ArrayBuffer;
}

const DATA_KEY_BYTES = 32;

export async function fieldOpener(
  deps: SpaceKeysDeps,
  householdId: string,
  field: string,
): Promise<FieldOpener> {
  checkField(field);
  return withDataKey(deps, householdId, (dataKey) => {
    const key = new ArrayBuffer(dataKey.length);
    new Uint8Array(key).set(dataKey);
    return { householdId, field, key };
  });
}

/**
 * The value sealed for the opener's space and field (in the worker): a sealed value of another space or field, a wrong
 * or wiped key, or an opener that is not one is `SEALED_VALUE_INVALID` — the caller fails closed.
 */
export function openWithFieldOpener(opener: FieldOpener, sealed: string): string {
  const { householdId, field, key } = (opener ?? {}) as Partial<FieldOpener>;
  if (
    typeof householdId !== "string" ||
    typeof field !== "string" ||
    !FIELD_RE.test(field) ||
    !(key instanceof ArrayBuffer) ||
    key.byteLength !== DATA_KEY_BYTES
  )
    throw new SpaceKeyError("SEALED_VALUE_INVALID");
  return decryptField(new Uint8Array(key), householdId, field, sealedBytes(sealed));
}

/** Zeroes the opener's key where it is still held (a moved key is detached and has nothing left to wipe). */
export function wipeFieldOpener(opener: FieldOpener): void {
  if (opener?.key instanceof ArrayBuffer && opener.key.byteLength > 0) new Uint8Array(opener.key).fill(0);
}

/** The largest byte payload one call may seal: a stored file (ARC-06 FR 4, IMP-19@main-flows FR 2) is at most 100 MiB, a statement's parsed rows (`file_parses.rows_sealed`) up to 256 MiB. */
export const SEAL_BYTES_MAX = 256 * 1024 * 1024;
const BYTES_VERSION = 1;
const PURPOSE_RE = /^[a-z][a-z0-9-]{0,30}:[A-Za-z0-9-]{1,64}$/;

export function checkPurpose(purpose: string): void {
  if (!PURPOSE_RE.test(purpose)) throw new Error("A sealed payload's purpose is «<kind>:<id>»");
}

function bytesAad(householdId: string, purpose: string): Buffer {
  return Buffer.from(`household:${householdId}|bytes:${purpose}`, "utf8");
}

/**
 * ARC-06 FR 4, NFR-01 FR 4: a file's bytes sealed with its space's key (AES-256-GCM), bound to the space and to its
 * purpose (e.g. `file:<id>`), so the ciphertext of one file or space cannot be opened as another. Layout: version
 * byte, 12-byte IV, 16-byte tag, ciphertext.
 */
export async function sealBytes(
  deps: SpaceKeysDeps,
  householdId: string,
  purpose: string,
  plaintext: Uint8Array,
): Promise<Buffer> {
  checkPurpose(purpose);
  if (plaintext.length > SEAL_BYTES_MAX)
    throw new Error(`A sealed payload is at most ${SEAL_BYTES_MAX} bytes`);
  return withDataKey(deps, householdId, (key) => encryptBytes(key, householdId, purpose, plaintext));
}

/** Bytes sealed with `key` for the space and purpose; the caller checked the purpose and the size. */
export function encryptBytes(
  key: Uint8Array,
  householdId: string,
  purpose: string,
  plaintext: Uint8Array,
): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(bytesAad(householdId, purpose));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([BYTES_VERSION]), iv, cipher.getAuthTag(), body]);
}

/** The bytes sealed with `key` for the space and purpose; anything else is `SEALED_VALUE_INVALID`. */
export function decryptBytes(
  key: Uint8Array,
  householdId: string,
  purpose: string,
  sealed: Uint8Array,
): Buffer {
  const bytes = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.length);
  if (bytes.length < 1 + IV_BYTES + TAG_BYTES || bytes[0] !== BYTES_VERSION)
    throw new SpaceKeyError("SEALED_VALUE_INVALID");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(1, 1 + IV_BYTES));
    decipher.setAAD(bytesAad(householdId, purpose));
    decipher.setAuthTag(bytes.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(bytes.subarray(1 + IV_BYTES + TAG_BYTES)), decipher.final()]);
  } catch {
    throw new SpaceKeyError("SEALED_VALUE_INVALID");
  }
}

/** The bytes `sealBytes` sealed for this space and purpose; anything else is `SEALED_VALUE_INVALID`. */
export async function openBytes(
  deps: SpaceKeysDeps,
  householdId: string,
  purpose: string,
  sealed: Uint8Array,
): Promise<Buffer> {
  checkPurpose(purpose);
  const bytes = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.length);
  if (bytes.length < 1 + IV_BYTES + TAG_BYTES || bytes[0] !== BYTES_VERSION)
    throw new SpaceKeyError("SEALED_VALUE_INVALID");
  return withDataKey(deps, householdId, (key) => decryptBytes(key, householdId, purpose, bytes));
}

/**
 * Moves one space's key to the current master key version: unwrapped through `from` (the same KMS, or the one that
 * made the old wrap), wrapped again through `deps.kms`. The new wrap is unwrapped and compared before it is stored,
 * the rewrap is recorded in the space's log before the row changes, and the row changes only if no one rewrapped it
 * meanwhile (false then). The data key stays the same and is wiped after use.
 */
async function rewrapOne(
  deps: SpaceKeysDeps,
  from: KeyManagement,
  householdId: string,
  key: StoredSpaceKey,
): Promise<boolean> {
  const dataKey = await unwrapStored(from, householdId, key);
  let next: StoredSpaceKey;
  try {
    const wrapped = await deps.kms.wrap(dataKey, { space: householdId });
    next = {
      keyId: key.keyId,
      masterKeyVersion: wrapped.masterKeyVersion,
      wrappedKey: Buffer.from(wrapped.ciphertext).toString("base64url"),
    };
    // The new wrap is checked before it replaces the old one: a faulty KMS answer must not lose the key once
    // the old master key version is retired.
    const check = await unwrapStored(deps.kms, householdId, next);
    try {
      if (check.length !== dataKey.length || !timingSafeEqual(check, dataKey))
        throw new Error("The new wrap does not unwrap to the same data key");
    } finally {
      check.fill(0);
    }
  } finally {
    dataKey.fill(0);
  }
  // The entry is written first, as for destroy: a failed write leaves the old wrap for the next run, and a
  // rewrap that loses the race below leaves at most an entry without a change — never a change without one.
  await deps.audit.keyRewrapped(householdId, key.keyId, key.masterKeyVersion, next.masterKeyVersion);
  return deps.store.inSpace(householdId, (tx) =>
    tx.rewrapSpaceKey(householdId, key.keyId, key.masterKeyVersion, next),
  );
}

/** The KMS that made older wraps, and which master key versions are its own. */
export interface RewrapSource {
  readonly kms: KeyManagement;
  owns(masterKeyVersion: string): boolean;
}

export interface RewrapFromResult {
  /** Keys wrapped by the source's versions when the run started (a dry run counts only these). */
  readonly found: number;
  /** Of them, moved to the current master key version of `deps.kms`. */
  readonly rewrapped: number;
  /** Spaces not read or keys not moved this run (the old wrap stays; a repeat tries again). */
  readonly failed: number;
}

/**
 * The one-time move of every space key off another KMS (NFR-01@PoC FR 3; security review of #722): each key whose
 * master key version `source` owns is unwrapped by it and wrapped by the installation's KMS, as the daily rewrap does
 * (checked, recorded in the space's log). Idempotent: a moved key is no longer the source's, so a repeat finds none.
 * `dryRun` only counts. Counts only: no key, wrap or space id leaves this function.
 */
export async function rewrapFromSource(
  deps: SpaceKeysDeps,
  source: RewrapSource,
  options: { readonly dryRun: boolean },
): Promise<RewrapFromResult> {
  let found = 0;
  let rewrapped = 0;
  let failed = 0;
  for (const householdId of await deps.store.spaceIds()) {
    try {
      const key = await deps.store.inSpace(householdId, (tx) => tx.spaceKey(householdId));
      if (!key || !source.owns(key.masterKeyVersion)) continue;
      found += 1;
      if (options.dryRun) continue;
      if (await rewrapOne(deps, source.kms, householdId, key)) rewrapped += 1;
      else failed += 1;
    } catch {
      // A space whose key could not be read (or moved) is counted, never named.
      failed += 1;
    }
  }
  return { found, rewrapped, failed };
}

/**
 * NFR-01@PoC FR 3 (a lost or wrong key file): how many space keys, not wrapped by `source`, the installation's KMS
 * cannot unwrap. More than none means the key file is not the one this database's keys were wrapped by (lost and made
 * again, or another installation's): nothing may be moved or sealed with it. Counts only.
 */
export async function unopenableSpaceKeys(deps: SpaceKeysDeps, source: RewrapSource): Promise<number> {
  let unopenable = 0;
  for (const householdId of await deps.store.spaceIds()) {
    try {
      const key = await deps.store.inSpace(householdId, (tx) => tx.spaceKey(householdId));
      if (!key || source.owns(key.masterKeyVersion)) continue;
      (await unwrapStored(deps.kms, householdId, key)).fill(0);
    } catch {
      unopenable += 1;
    }
  }
  return unopenable;
}

/**
 * ARC-06 FR 3: the daily task. Every space's key wrapped by an older master key version is unwrapped and wrapped
 * again with the current one; the data key stays the same, so sealed values open before, during and after (no
 * downtime). The new wrap is unwrapped and compared before it is stored, each rewrap is recorded in the space's
 * log before the row changes, and the row changes only if no one rewrapped it meanwhile. A space still `pending:`
 * gets its key; a
 * destroyed key is never replaced. One space's failure does not stop the others.
 */
export async function rewrapSpaceKeys(deps: SpaceKeysDeps): Promise<RewrapResult> {
  const current = await deps.kms.currentVersion();
  let rewrapped = 0;
  let provisioned = 0;
  let failed = 0;
  for (const householdId of await deps.store.spaceIds()) {
    try {
      const { ref, key } = await deps.store.inSpace(householdId, async (tx) => ({
        ref: await tx.encryptionKeyRef(householdId),
        key: await tx.spaceKey(householdId),
      }));
      if (key) {
        if (key.masterKeyVersion === current) continue;
        if (await rewrapOne(deps, deps.kms, householdId, key)) rewrapped += 1;
      } else if (ref?.startsWith(keyRef.pendingPrefix)) {
        const fresh = await newSpaceKey(deps.kms, householdId);
        const after = keyRef.live(fresh.keyId);
        const made = await deps.store.inSpace(householdId, async (tx) => {
          if (!(await tx.replaceKeyRef(householdId, ref, after))) return false;
          await tx.insertSpaceKey(householdId, fresh);
          return true;
        });
        if (made) {
          provisioned += 1;
          await deps.audit.keyProvisioned(householdId, fresh.keyId, ref, after);
        }
      }
    } catch {
      failed += 1;
    }
  }
  return { rewrapped, provisioned, failed };
}

/** Destroy attempts when the key changes under the call (a provisioning or another destroy in between). */
export const DESTROY_ATTEMPTS = 3;

/**
 * ARC-06 FR 5, NFR-12 FR 3: destroys a space's key. The wrap is deleted and the reference becomes `destroyed:<id>`;
 * the space's sealed values can no longer be opened. Copies keep the wrap until they rotate out (≤ 35 days).
 * Recorded in the platform log before anything changes. A space still `pending:` is marked `destroyed:<its id>`, so
 * it never gets a key. The change runs under the lock of the space's record and re-checks what it read: a key
 * provisioned or rewrapped in between is caught and the destruction starts again (with its own entry), so a
 * destroyed space never keeps a key. `finish` runs in the same locked transaction after the key is gone (the
 * erasure deletes the space's record there, ADR-0013). Repeating it does nothing.
 */
export async function destroySpaceKey(
  deps: SpaceKeysDeps,
  householdId: string,
  finish?: (tx: SpacesTx) => Promise<void>,
): Promise<{ readonly destroyed: boolean }> {
  const read = (tx: SpacesTx) =>
    Promise.all([tx.encryptionKeyRef(householdId), tx.spaceKey(householdId)]).then(([ref, key]) => ({
      ref,
      key,
    }));
  for (let attempt = 0; attempt < DESTROY_ATTEMPTS; attempt++) {
    const seen = await deps.store.inSpace(householdId, read);
    const pending = !seen.key && seen.ref?.startsWith(keyRef.pendingPrefix) === true;
    if (!seen.key && !pending && !finish) return { destroyed: false };
    // The entry is written first: if it fails, nothing changed and a repeat tries again. A failure after it leaves
    // at most a second entry on the repeat — never a destroyed key without one. A space that never had a key is
    // recorded under its own id.
    if (seen.key) await deps.audit.keyDestroyed(seen.key.keyId);
    else if (pending) await deps.audit.keyDestroyed(householdId);
    // A repeat (or a re-application after a restore) on a space whose key is already destroyed still records the
    // step that deletes its record.
    else if (finish && seen.ref?.startsWith(keyRef.destroyedPrefix))
      await deps.audit.keyDestroyed(seen.ref.slice(keyRef.destroyedPrefix.length));
    const done = await deps.store.inSpace(householdId, async (tx) => {
      await tx.lockSpace(householdId);
      const now = await read(tx);
      if (now.ref !== seen.ref || now.key?.keyId !== seen.key?.keyId) return false;
      // A replacement of the data key in progress holds the new key's wrap: it goes with the key (NFR-01@PoC FR 3).
      await tx.deleteKeyRotation(householdId);
      if (seen.key) {
        await tx.deleteSpaceKey(householdId, seen.key.keyId);
        if (
          !(await tx.replaceKeyRef(
            householdId,
            keyRef.live(seen.key.keyId),
            keyRef.destroyed(seen.key.keyId),
          ))
        )
          throw new Error("The key reference of the space changed under its lock");
      } else if (pending && seen.ref) {
        if (!(await tx.replaceKeyRef(householdId, seen.ref, keyRef.destroyed(householdId))))
          throw new Error("The key reference of the space changed under its lock");
      }
      if (finish) await finish(tx);
      return true;
    });
    if (done) return { destroyed: seen.key !== null };
  }
  throw new Error("The space's key kept changing while it was being destroyed");
}
