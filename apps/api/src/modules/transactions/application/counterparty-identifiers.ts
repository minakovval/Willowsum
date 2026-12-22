import { createHmac, randomBytes } from "node:crypto";
import { AUDIT_MASK } from "../../audit/index.ts";
import { counterpartyCode, identifierTail, normalIban, sameIdentifier } from "../domain/index.ts";
import type { CounterpartyIdentifiersInput } from "../domain/index.ts";
import type { TransactionAuditValue } from "./hand-off.ts";

/**
 * The counterparty's IBAN and code of an import's rows as stored (IMP-01@import FR 24, 0031_counterparty_identifiers.sql):
 * personal ones sealed with the space's key, each with the keyed hash it is compared by.
 */

export const IBAN_FIELD = "transactions.counterpartyIban";
export const CODE_FIELD = "transactions.counterpartyCode";
export const HASH_SECRET_FIELD = "transactions.counterpartyHashSecret";

/** Module household's `SpaceKeys`, as this module uses it. */
export interface IdentifierKeys {
  seal(householdId: string, field: string, plaintext: string): Promise<string>;
  sealAll(householdId: string, field: string, plaintexts: readonly string[]): Promise<string[]>;
  open(householdId: string, field: string, sealed: string): Promise<string>;
}

export interface StoredIdentifiers {
  readonly iban: { readonly sealed: string; readonly tail: string; readonly hash: Buffer } | null;
  /** `sealed` with the tail that may be shown (null — none), or `public`: a ЄДРПОУ in full. */
  readonly code:
    | { readonly sealed: string; readonly tail: string | null; readonly hash: Buffer }
    | { readonly public: string; readonly hash: Buffer }
    | null;
}

export interface IdentifiersTx {
  /** The space's sealed hash secret; null — none yet. */
  hashSecret(householdId: string): Promise<string | null>;
  /** Keeps the secret unless the space has one already; the one it has now. */
  keepHashSecret(householdId: string, sealed: string): Promise<string>;
  insertIdentifiers(householdId: string, transactionId: string, ids: StoredIdentifiers): Promise<void>;
  /** The IBAN hashes of those of `transactionIds` that have one; a transaction of another space is in none. */
  ibanHashes(
    householdId: string,
    transactionIds: readonly string[],
  ): Promise<readonly { readonly transactionId: string; readonly hash: Buffer }[]>;
  /**
   * The counterparties of the space's transactions with one of these hashes, each pair once: shown ones only, none of the
   * batch `exceptBatchId`.
   */
  counterpartiesOf(
    householdId: string,
    exceptBatchId: string,
    hashes: { readonly ibans: readonly Buffer[]; readonly codes: readonly Buffer[] },
  ): Promise<
    readonly { readonly kind: "iban" | "code"; readonly hash: Buffer; readonly counterparty: string }[]
  >;
}

/**
 * FR 24: the hash identifiers are compared by without opening them — HMAC-SHA-256 under the space's own secret, so one
 * IBAN has different hashes in two spaces (AC29). The kind is hashed too: a code never equals an IBAN.
 */
export function identifierHash(secret: string, kind: "iban" | "code", value: string): Buffer {
  return createHmac("sha256", Buffer.from(secret, "base64url")).update(`${kind}:${value}`, "utf8").digest();
}

/** The space's hash secret, made at the first identifier the space keeps. */
async function hashSecretOf(keys: IdentifierKeys, tx: IdentifiersTx, householdId: string): Promise<string> {
  const sealed =
    (await tx.hashSecret(householdId)) ??
    (await tx.keepHashSecret(
      householdId,
      await keys.seal(householdId, HASH_SECRET_FIELD, randomBytes(32).toString("base64url")),
    ));
  return keys.open(householdId, HASH_SECRET_FIELD, sealed);
}

/**
 * What to store for each of `rows`, in their order; null — the row has no identifier (then no key is read either). A
 * text that is not an IBAN in `iban` is not one: nothing is kept of it. Fails closed: without the space's keys a row
 * with an identifier is an error, never a value stored in the clear or dropped silently.
 */
export async function protectIdentifiers(
  keys: IdentifierKeys | undefined,
  tx: IdentifiersTx,
  householdId: string,
  rows: readonly (CounterpartyIdentifiersInput | undefined)[],
): Promise<(StoredIdentifiers | null)[]> {
  const read = rows.map((r) => ({ iban: normalIban(r?.iban), code: counterpartyCode(r?.code) }));
  if (read.every((r) => r.iban === null && r.code === null)) return rows.map(() => null);
  if (!keys) throw new Error("the counterparty's identifiers need the space's keys");
  const secret = await hashSecretOf(keys, tx, householdId);
  const ibans = read.flatMap((r) => r.iban ?? []);
  const codes = read.flatMap((r) => (r.code && !r.code.public ? [r.code.value] : []));
  const sealedIbans = (await keys.sealAll(householdId, IBAN_FIELD, ibans)).values();
  const sealedCodes = (await keys.sealAll(householdId, CODE_FIELD, codes)).values();
  return read.map(({ iban, code }) => {
    if (iban === null && code === null) return null;
    return {
      iban:
        iban === null
          ? null
          : {
              sealed: sealedIbans.next().value!,
              tail: identifierTail(iban)!,
              hash: identifierHash(secret, "iban", iban),
            },
      code:
        code === null
          ? null
          : {
              ...(code.public
                ? { public: code.value }
                : { sealed: sealedCodes.next().value!, tail: identifierTail(code.value) }),
              hash: identifierHash(secret, "code", code.value),
            },
    };
  });
}

/** A masked identifier or bare digits in place of a counterparty: no name another row could take. */
const isName = (text: string) => /\p{L}/u.test(text) && !/^[…•]/u.test(text);

/**
 * FR 26: the counterparty each row takes from the space's earlier transactions, by its code, else (it has none) by its
 * IBAN; null — the name of the file stays: nothing known, or several counterparties under one identifier (a payment
 * intermediary, AC26). The batch being written is not «earlier»: an intermediary's names within one import stay apart.
 */
export async function knownCounterparties(
  tx: IdentifiersTx,
  householdId: string,
  batchId: string,
  rows: readonly (StoredIdentifiers | null)[],
): Promise<(string | null)[]> {
  const keyOf = (kind: string, hash: Buffer) => `${kind}:${hash.toString("hex")}`;
  const unique = (hashes: Buffer[]) => [...new Map(hashes.map((h) => [h.toString("hex"), h])).values()];
  const codes = unique(rows.flatMap((r) => r?.code?.hash ?? []));
  const ibans = unique(rows.flatMap((r) => (r?.iban && !r.code ? [r.iban.hash] : [])));
  if (codes.length + ibans.length === 0) return rows.map(() => null);
  const names = new Map<string, Set<string>>();
  for (const f of await tx.counterpartiesOf(householdId, batchId, { ibans, codes })) {
    if (!isName(f.counterparty)) continue;
    const key = keyOf(f.kind, f.hash);
    names.set(key, (names.get(key) ?? new Set()).add(f.counterparty));
  }
  return rows.map((r) => {
    const key = r?.code ? keyOf("code", r.code.hash) : r?.iban ? keyOf("iban", r.iban.hash) : null;
    const found = key === null ? undefined : names.get(key);
    return found?.size === 1 ? [...found][0]! : null;
  });
}

/** The space's log says that a row brought an identifier, never which: masked whole here, and marked sensitive. */
export function identifiersAudit(ids: StoredIdentifiers | null): TransactionAuditValue[] {
  return (["iban", "code"] as const)
    .filter((kind) => ids?.[kind])
    .map((kind) => ({
      field: kind === "iban" ? "counterpartyIban" : "counterpartyCode",
      before: null,
      after: AUDIT_MASK,
      sensitive: true,
    }));
}

/** An account of the space with its number as module accounts opens it (`full`; null — none kept). */
export interface OwnAccountIban {
  readonly accountId: string;
  readonly full: string | null;
}

/**
 * IMP-03@import FR 26, AC30, AC31: of the transactions `transactionIds`, which name in the counterparty's IBAN of their
 * file which of the space's accounts — a full IBAN equal to the account's, compared by the space's keyed hash
 * (`sameIdentifier`); 4 last characters are never compared. Only the accounts `accounts` gives are looked for, and it is
 * called (each number is opened then) only when a transaction asked about has an IBAN. No IBAN leaves this function: the
 * answer is the transaction's id with the accounts' ids; one with none is absent.
 */
export async function accountsNamedByIban(
  keys: Pick<IdentifierKeys, "open">,
  tx: IdentifiersTx,
  householdId: string,
  transactionIds: readonly string[],
  accounts: () => Promise<readonly OwnAccountIban[]>,
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const named = new Map<string, ReadonlySet<string>>();
  if (transactionIds.length === 0) return named;
  const rows = await tx.ibanHashes(householdId, transactionIds);
  const sealed = rows.length === 0 ? null : await tx.hashSecret(householdId);
  if (sealed === null) return named;
  const secret = await keys.open(householdId, HASH_SECRET_FIELD, sealed);
  const own = (await accounts()).flatMap((a) => {
    const iban = normalIban(a.full);
    return iban === null ? [] : [{ accountId: a.accountId, hash: identifierHash(secret, "iban", iban) }];
  });
  for (const row of rows) {
    const found = own.filter((a) => sameIdentifier(a.hash, row.hash)).map((a) => a.accountId);
    if (found.length > 0) named.set(row.transactionId, new Set(found));
  }
  return named;
}
