import { currencyCode, isId, Money } from "@willowsum/domain-kernel";
import {
  ACCOUNT_TYPES,
  EVENT_TYPES,
  assertBalanced,
  balanceMovements,
  dailyMovements,
  conversionsFor,
  LedgerError,
  naturalBalance,
  postingsFor,
  refKey,
  reversalOf,
  RULES_VERSION,
  type AccountRef,
  type AccountType,
  type EntryConversion,
  type LedgerEvent,
  type LedgerEventType,
  type Posting,
  type PostingLeg,
  type DayMovement,
  type ServiceAccount,
} from "../domain/index.ts";

/** Ports and use cases of the journal (FIN-04@PoC, ARC-11; ADR-0011). Adapters are wired in ../index.ts. */

export interface LedgerAccount {
  readonly id: string;
  readonly type: AccountType;
  readonly currency: string;
}

/** The module (and its record) whose event made an entry; texts live there, not in the ledger. */
export interface EntrySource {
  readonly module: string;
  readonly id: string;
}

export interface StoredPosting {
  readonly debitAccountId: string;
  readonly creditAccountId: string;
  readonly amount: Money;
  /** The event's leg this posting is (IMP-02@PoC FR 5); none for the other events. */
  readonly leg?: PostingLeg;
}

/**
 * A leg of an entry (IMP-02@PoC FR 5, AC11), as the event `legs` gave it: `main` — the amount on the account, signed
 * from its side (positive into it); `fee` — the fee charged from the account, positive. A reversal's legs are the
 * same with the opposite sign.
 */
export interface EntryLeg {
  readonly kind: PostingLeg;
  readonly accountId: string;
  readonly amount: Money;
}

export interface Entry {
  readonly id: string;
  readonly source: EntrySource;
  /** The event type, or `reversal`. */
  readonly eventType: string;
  /** When it happened (YYYY-MM-DD). */
  readonly operationDate: string;
  /** When the system recorded it (set by the database; ISO 8601 UTC with microseconds). */
  readonly recordedAt: string;
  readonly rulesVersion: number;
  readonly reversesEntryId: string | null;
  readonly postings: readonly StoredPosting[];
  /**
   * The rates of a cross-currency entry (FIN-04 EC1, ARC-11 «Запис проводок»): for the account in another currency than
   * the entry's, its actual amount, the entry's actual amount, the converted amount and the explicit dated rate. Empty
   * for an entry in one currency; a reversal keeps the rates of the entry it reverses.
   */
  readonly conversions: readonly EntryConversion[];
  /** The legs of an entry made by the event `legs` or a `transaction` with a fee, in order, the fee last (IMP-02@PoC FR 5); empty for the others. */
  readonly legs: readonly EntryLeg[];
}

export interface NewEntry {
  readonly id: string;
  readonly source: EntrySource;
  readonly eventType: string;
  readonly operationDate: string;
  readonly rulesVersion: number;
  readonly idempotencyKey: string;
  readonly reversesEntryId: string | null;
}

/** The checks of the daily integrity check (FIN-04 FR 9, AC6; ARC-11 «Перевірки цілісності»). */
export const INTEGRITY_CHECKS = [
  "unbalanced-entry",
  "empty-entry",
  "reversal-mismatch",
  "balance-cache",
] as const;
export type LedgerIntegrityCheck = (typeof INTEGRITY_CHECKS)[number];
/**
 * The checks of the source events (ARC-11@accounts FR 23), answered with the source modules: `missing-entry` — a
 * source record that should have an entry in effect and has none; `stuck-hand-off` — a source event not handed to the
 * journal after HAND_OFF_GRACE_MS.
 */
export const SOURCE_CHECKS = ["missing-entry", "stuck-hand-off"] as const;
export type SourceCheck = (typeof SOURCE_CHECKS)[number];
export type IntegrityCheck = LedgerIntegrityCheck | SourceCheck;
/** What the ledger's own tables show of one space. */
export type LedgerFindings = Record<LedgerIntegrityCheck, number>;
/**
 * How many entries fail each check; for `balance-cache`, how many accounts' cached balances differ from postings; for
 * the source checks (present only when the run has sources), how many records or events.
 */
export type IntegrityFindings = LedgerFindings & Partial<Record<SourceCheck, number>>;

/** A source record this young may still be on its way to the journal (ARC-04 hand-off). */
export const HAND_OFF_GRACE_MS = 60 * 60 * 1000;
/** Source records read at once: a large space is checked page by page, never loaded whole. */
export const SOURCE_PAGE = 1000;

/** A module whose events become journal entries, as the daily check asks it. Reads only; ids and counts. */
export interface SourceEvents {
  /** The `source` module of its entries. */
  readonly module: string;
  /**
   * The source ids of up to `limit` records, last changed before `before`, that must have an entry in effect, after
   * the cursor `after`; `next` — the cursor of the next page, null on the last. Absent for a module whose events leave
   * no record to compare (their hand-offs are checked instead).
   */
  expected?(
    householdId: string,
    before: Date,
    after: string | null,
    limit: number,
  ): Promise<{ readonly sourceIds: readonly string[]; readonly next: string | null }>;
  /** Events made before `before` that are still not handed to the journal. */
  stuckHandOffs(householdId: string, before: Date): Promise<number>;
}

/** One transaction of the ledger schema, bound to one space. */
export interface LedgerTx {
  /** The space's accounts among `ids` (another space's accounts are not seen). */
  accounts(ids: readonly string[]): Promise<LedgerAccount[]>;
  ensureServiceAccount(kind: ServiceAccount, currency: string, newId: string): Promise<LedgerAccount>;
  ensureOwnedAccount(
    owner: EntrySource,
    account: { readonly type: AccountType; readonly currency: string },
    newId: string,
  ): Promise<LedgerAccount>;
  entry(id: string): Promise<Entry | null>;
  entryByKey(idempotencyKey: string): Promise<Entry | null>;
  /** The entries that exist among the idempotency keys. */
  entriesByKeys(idempotencyKeys: readonly string[]): Promise<(Entry & { readonly idempotencyKey: string })[]>;
  /** The id of the entry that reverses `entryId`, if any. */
  reversalOf(entryId: string): Promise<string | null>;
  /** The latest operation date of an entry with a posting on the account; null when it has none. */
  latestOperationDate(accountId: string): Promise<string | null>;
  /** The earliest operation date of the entries in effect on the account of an event type not in `except`. */
  earliestOperationDate(accountId: string, except: readonly string[]): Promise<string | null>;
  /** The source's entries of one event type that no entry reverses, in the order they were recorded. */
  liveEntries(source: EntrySource, eventType: string): Promise<Entry[]>;
  /** `liveEntries` of many records of one module at once. */
  liveEntriesOf(sourceModule: string, sourceIds: readonly string[], eventType: string): Promise<Entry[]>;
  /** Whether an entry in effect (neither a reversal nor reversed) of another event type has a posting on the account. */
  hasLiveEntries(accountId: string, exceptEventTypes: readonly string[]): Promise<boolean>;
  /** The entries in effect of the event types given with a posting on the account, in the order recorded. */
  liveEntriesOn(accountId: string, eventTypes: readonly string[]): Promise<Entry[]>;
  /**
   * The sum debited to the account by entries in effect (neither a reversal nor reversed) dated after `after` and up to
   * `through`, of any event type but those given; a decimal string.
   */
  debitedBetween(
    accountId: string,
    after: string,
    through: string,
    exceptEventTypes: readonly string[],
  ): Promise<string>;
  /** False when an entry with this idempotency key already exists (nothing is written then). */
  insertEntry(entry: NewEntry): Promise<boolean>;
  insertPostings(entryId: string, postings: readonly StoredPosting[]): Promise<void>;
  /** `insertEntry` of many entries in one statement; the keys of those inserted. */
  insertEntries(entries: readonly NewEntry[]): Promise<readonly string[]>;
  /** The postings and rates of many entries of this transaction, each kind in one statement. */
  insertLines(
    lines: readonly {
      readonly entryId: string;
      readonly postings: readonly StoredPosting[];
      readonly conversions: readonly EntryConversion[];
    }[],
  ): Promise<void>;
  /** The rates of a cross-currency entry, with the entry and its postings in this transaction. */
  insertConversions(entryId: string, conversions: readonly EntryConversion[]): Promise<void>;
  /**
   * The event «проводку записано» of a new entry, in this transaction (ARC-11, ARC-04 FR 2): it is published only if
   * the entry commits. Never called for an idempotent repeat, which writes nothing.
   */
  recorded(entry: Entry): Promise<void>;
  /** `recorded` of many entries: one event each, in their order. */
  recordedMany(entries: readonly Entry[]): Promise<void>;
  /** Debit and credit totals of an account over entries dated up to `date`, recorded up to `asKnownAt`. */
  totals(
    accountId: string,
    date: string,
    asKnownAt: string | null,
  ): Promise<{ debits: string; credits: string }>;
  /**
   * The daily balance cache (ARC-11 «Баланси і продуктивність»): debit and credit totals of an account from its cached
   * row of the latest day up to `date`, or null when the cache cannot serve them — the account has no cache yet, or
   * `asKnownAt` is earlier than an entry the cache holds (then only the postings tell what was known).
   */
  cachedTotals(
    accountId: string,
    date: string,
    asKnownAt: string | null,
  ): Promise<{ debits: string; credits: string } | null>;
  /** The version of an account's balance cache, or null when the account has no cache yet. */
  balanceVersion(accountId: string): Promise<number | null>;
  /**
   * Adds an entry's movement on `day` to the account's cache, if its version is still `expected` (version check):
   * false when another transaction changed it first (a conflict; nothing is written). With `expected` null the
   * account has no cache yet: it is made from the account's postings, this transaction's included.
   */
  moveBalance(
    accountId: string,
    expected: number | null,
    day: string,
    debits: Money,
    credits: Money,
  ): Promise<boolean>;
  /** `moveBalance` of one account over many days at once, under one version check and one new version. */
  moveBalanceDays(accountId: string, expected: number | null, days: readonly DayMovement[]): Promise<boolean>;
  /** The space's accounts, all of them (`accountId` null) or the one given; ids in ascending order. */
  accountIds(accountId: string | null): Promise<string[]>;
  /** Rebuilds an account's cache from its postings under a new version; the number of days it holds. */
  rebuildBalance(accountId: string): Promise<number>;
  integrity(): Promise<LedgerFindings>;
  /** Which of the source records have no entry in effect (neither a reversal nor reversed). */
  unjournaled(sourceModule: string, sourceIds: readonly string[]): Promise<readonly string[]>;
}

export interface LedgerStore {
  /** One database transaction bound to the space: everything inside is written together or not at all. */
  inHousehold<T>(householdId: string, work: (tx: LedgerTx) => Promise<T>): Promise<T>;
}

export interface JournalDeps {
  readonly store: LedgerStore;
  readonly newId: () => string;
}

/** An event to post: the source record, the source's event id as the idempotency key, the operation date. */
export interface PostInput {
  readonly source: EntrySource;
  readonly idempotencyKey: string;
  readonly operationDate: string;
  readonly event: LedgerEvent;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar date YYYY-MM-DD (FIN-04 FR 6: balances are «on a date»). */
export function assertDate(value: string): void {
  const m = DATE_RE.exec(value);
  const valid =
    m !== null &&
    new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)).toISOString().slice(0, 10) === value &&
    +m[1]! >= 1900;
  if (!valid) throw new LedgerError("INVALID_DATE", "A date must be a calendar date YYYY-MM-DD");
}

/** A moment in strict ISO 8601, as `recordedAt` is written: date, `T`, time, up to 6 fraction digits, `Z` or ±hh:mm. */
const MOMENT_RE =
  /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,6})?(Z|[+-](0\d|1[0-4]):[0-5]\d)$/;

/** Checks a moment before it reaches the database, so a bad one is INVALID_DATE and never a raw 22007. */
export function assertMoment(value: string): void {
  const m = MOMENT_RE.exec(value);
  if (m !== null) {
    try {
      assertDate(m[1]!);
      return;
    } catch {
      // falls through to the moment's own error
    }
  }
  throw new LedgerError(
    "INVALID_DATE",
    "asKnownAt must be an ISO 8601 time, e.g. 2026-06-30T10:00:00.000000Z",
  );
}

function assertId(id: string, code: string): void {
  if (!isId(id)) throw new LedgerError(code, "An identifier must be a UUID");
}

function assertSource(source: EntrySource): void {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(source.module))
    throw new LedgerError("INVALID_SOURCE", "Unknown source module");
  assertId(source.id, "INVALID_SOURCE");
}

/** A code, not text (ARC-11: no free text in the journal): the source's event id, 1–200 characters. */
const KEY_RE = /^[A-Za-z0-9:._-]{1,200}$/;

function assertKey(key: string): void {
  if (!KEY_RE.test(key))
    throw new LedgerError(
      "INVALID_IDEMPOTENCY_KEY",
      "An idempotency key has 1–200 characters: letters, digits and : . _ -",
    );
}

/**
 * The key of a posting's side: an owner module's account by its id, a service account by its kind and the posting's
 * currency (one per currency: a cross-currency entry has «Валютна різниця» in each of its currencies).
 */
const sideKey = (ref: AccountRef, posting: Posting): string =>
  "account" in ref ? refKey(ref) : `${refKey(ref)}:${posting.amount.currency}`;

/** Resolves every side of the postings to an account of the space; service accounts are made on first use. */
async function resolve(
  tx: LedgerTx,
  deps: JournalDeps,
  postings: readonly Posting[],
): Promise<Map<string, LedgerAccount>> {
  const resolved = new Map<string, LedgerAccount>();
  const ids = [
    ...new Set(
      postings.flatMap((p) => [p.debit, p.credit]).flatMap((r) => ("account" in r ? [r.account] : [])),
    ),
  ];
  for (const id of ids) assertId(id, "UNKNOWN_ACCOUNT");
  const found = await tx.accounts(ids);
  for (const a of found) resolved.set(refKey({ account: a.id }), a);
  if (found.length !== ids.length)
    throw new LedgerError("UNKNOWN_ACCOUNT", "An account of the event does not exist in this space");
  // In one order (kind and currency), so two transactions making them for the first time never wait on each other.
  const services = new Map<string, { kind: ServiceAccount; currency: string }>();
  for (const p of postings)
    for (const ref of [p.debit, p.credit])
      if ("service" in ref) services.set(sideKey(ref, p), { kind: ref.service, currency: p.amount.currency });
  for (const [key, { kind, currency }] of [...services].sort(([a], [b]) => (a < b ? -1 : 1)))
    resolved.set(key, await tx.ensureServiceAccount(kind, currency, deps.newId()));
  return resolved;
}

/** The postings on the accounts found, once every side is in the posting's currency. */
function storedPostings(
  accounts: ReadonlyMap<string, LedgerAccount>,
  postings: readonly Posting[],
): StoredPosting[] {
  const account = (ref: AccountRef, p: Posting) => accounts.get(sideKey(ref, p))!;
  assertBalanced(postings, (ref, p) => account(ref, p).currency);
  return postings.map((p) => ({
    debitAccountId: account(p.debit, p).id,
    creditAccountId: account(p.credit, p).id,
    amount: p.amount,
    ...(p.leg ? { leg: p.leg } : {}),
  }));
}

/** Writes one entry with its postings, or returns the entry already made with the same idempotency key. */
async function write(
  tx: LedgerTx,
  deps: JournalDeps,
  header: Omit<NewEntry, "id" | "rulesVersion">,
  postings: readonly Posting[],
  conversions: readonly EntryConversion[],
): Promise<Entry> {
  assertKey(header.idempotencyKey);
  assertDate(header.operationDate);
  assertSource(header.source);
  const existing = await tx.entryByKey(header.idempotencyKey);
  if (existing) return existing;
  const stored = storedPostings(await resolve(tx, deps, postings), postings);
  const id = deps.newId();
  if (!(await tx.insertEntry({ ...header, id, rulesVersion: RULES_VERSION })))
    return (await tx.entryByKey(header.idempotencyKey))!;
  await tx.insertPostings(id, stored);
  if (conversions.length > 0) await tx.insertConversions(id, conversions);
  await moveBalances(tx, header.operationDate, stored);
  const entry = (await tx.entry(id))!;
  await tx.recorded(entry);
  return entry;
}

/** At most this many tries of one account's cache update before the entry is refused (and rolled back). */
export const BALANCE_ATTEMPTS = 5;

/**
 * Adds an entry's postings to the daily balance cache in the entry's transaction (ARC-11 «Баланси і продуктивність»):
 * per account, in the order of the ids, with a version check; a conflict — another entry on the same account changed
 * the cache first — is retried on the fresh version, so concurrent entries never lose each other's amounts.
 */
async function moveBalances(tx: LedgerTx, day: string, postings: readonly StoredPosting[]): Promise<void> {
  for (const m of balanceMovements(postings))
    await withVersion(tx, m.accountId, (expected) =>
      tx.moveBalance(m.accountId, expected, day, m.debits, m.credits),
    );
}

/** One account's cache update under the version check, tried again on a conflict. */
async function withVersion(
  tx: LedgerTx,
  accountId: string,
  move: (expected: number | null) => Promise<boolean>,
): Promise<void> {
  for (let attempt = 0; attempt < BALANCE_ATTEMPTS; attempt++)
    if (await move(await tx.balanceVersion(accountId))) return;
  throw new LedgerError("BALANCE_CONFLICT", "The balance of an account kept changing; try again");
}

/** The entry's header and postings by the rules; everything `post` refuses before it reads anything. */
function prepare(input: PostInput) {
  // An event without a rule is refused before anything is read or written (ARC-11).
  const postings = postingsFor(input.event);
  assertKey(input.idempotencyKey);
  assertDate(input.operationDate);
  // A cross-currency event keeps its explicit dated rate on the entry (FIN-04 EC1, ARC-11).
  const conversions = conversionsFor(input.event, input.operationDate);
  assertSource(input.source);
  const header = {
    source: input.source,
    eventType: input.event.type,
    operationDate: input.operationDate,
    idempotencyKey: input.idempotencyKey,
    reversesEntryId: null,
  };
  return { header, postings, conversions };
}

async function postIn(tx: LedgerTx, deps: JournalDeps, input: PostInput): Promise<Entry> {
  const { header, postings, conversions } = prepare(input);
  return write(tx, deps, header, postings, conversions);
}

/**
 * NFR-04: `post` of many events in one transaction — the same entries, idempotency keys and events as posting them one
 * by one in this order, with the entries and postings written together and each account's balance cache changed once.
 * A key already used, or repeated among the inputs, gives the entry made for it. One refused event refuses them all.
 */
export async function postMany(
  deps: JournalDeps,
  householdId: string,
  inputs: readonly PostInput[],
): Promise<Entry[]> {
  const prepared = inputs.map(prepare);
  if (prepared.length === 0) return [];
  return deps.store.inHousehold(householdId, async (tx) => {
    const keys = prepared.map((p) => p.header.idempotencyKey);
    const byKey = new Map<string, Entry>();
    for (const e of await tx.entriesByKeys(keys)) byKey.set(e.idempotencyKey, e);
    const fresh = new Map<string, (typeof prepared)[number]>();
    for (const p of prepared)
      if (!byKey.has(p.header.idempotencyKey) && !fresh.has(p.header.idempotencyKey))
        fresh.set(p.header.idempotencyKey, p);
    const accounts = await resolve(
      tx,
      deps,
      [...fresh.values()].flatMap((p) => p.postings),
    );
    const made = [...fresh.values()].map((p) => ({
      entry: { ...p.header, id: deps.newId(), rulesVersion: RULES_VERSION },
      postings: storedPostings(accounts, p.postings),
      conversions: p.conversions,
    }));
    const inserted = new Set(await tx.insertEntries(made.map((m) => m.entry)));
    const written = made.filter((m) => inserted.has(m.entry.idempotencyKey));
    // Every posting before any balance: an account's first cache is built from the postings (`moveBalanceDays`), and
    // then holds all of them already.
    await tx.insertLines(written.map((m) => ({ ...m, entryId: m.entry.id })));
    const movements = dailyMovements(
      written.map((m) => ({ day: m.entry.operationDate, postings: m.postings })),
    );
    for (const m of movements)
      await withVersion(tx, m.accountId, (expected) => tx.moveBalanceDays(m.accountId, expected, m.days));
    const read = await tx.entriesByKeys([...fresh.keys()]);
    for (const e of read) byKey.set(e.idempotencyKey, e);
    // One event per entry this call made, in the order of the inputs.
    await tx.recordedMany(written.map((m) => byKey.get(m.entry.idempotencyKey)!));
    return keys.map((key) => byKey.get(key)!);
  });
}

async function reverseIn(
  tx: LedgerTx,
  deps: JournalDeps,
  entryId: string,
  idempotencyKey: string,
): Promise<Entry> {
  assertKey(idempotencyKey);
  assertId(entryId, "ENTRY_NOT_FOUND");
  const repeated = await tx.entryByKey(idempotencyKey);
  if (repeated) {
    // A repeat returns only the reversal this key made for this entry; another entry's key is never "the reversal".
    if (repeated.reversesEntryId !== entryId)
      throw new LedgerError("IDEMPOTENCY_KEY_REUSED", "This idempotency key belongs to another entry");
    return repeated;
  }
  const original = await tx.entry(entryId);
  if (!original) throw new LedgerError("ENTRY_NOT_FOUND", "No such entry in this space");
  if (original.reversesEntryId !== null)
    throw new LedgerError("REVERSAL_OF_REVERSAL", "A reversal is not reversed; post a new entry instead");
  if ((await tx.reversalOf(entryId)) !== null)
    throw new LedgerError("ALREADY_REVERSED", "This entry has already been reversed");
  const postings = original.postings.map((p): Posting => ({
    debit: { account: p.debitAccountId },
    credit: { account: p.creditAccountId },
    amount: p.amount,
    ...(p.leg ? { leg: p.leg } : {}),
  }));
  // Dated as the original, so balances on every later date are as if the original had not been posted.
  return write(
    tx,
    deps,
    {
      source: original.source,
      eventType: "reversal",
      operationDate: original.operationDate,
      idempotencyKey,
      reversesEntryId: entryId,
    },
    reversalOf(postings),
    // The same rates: a reversal offsets the entry exactly, in every currency.
    original.conversions,
  );
}

/** Posts an event (FIN-04 FR 2, AC1, AC2): its balanced posting set in one database transaction. Idempotent. */
export async function post(deps: JournalDeps, householdId: string, input: PostInput): Promise<Entry> {
  return deps.store.inHousehold(householdId, (tx) => postIn(tx, deps, input));
}

/** Deleting an event (FIN-04 FR 5, AC3): a reversal entry that exactly offsets the original. Idempotent by key. */
export async function reverse(
  deps: JournalDeps,
  householdId: string,
  entryId: string,
  idempotencyKey: string,
): Promise<Entry> {
  return deps.store.inHousehold(householdId, (tx) => reverseIn(tx, deps, entryId, idempotencyKey));
}

/**
 * Changing an event (FIN-04 FR 5, AC3): the reversal of the old entry and the new entry, in one transaction.
 * Nothing is changed in place. Idempotent by the replacement's key.
 */
export async function correct(
  deps: JournalDeps,
  householdId: string,
  entryId: string,
  replacement: PostInput,
): Promise<{ readonly reversal: Entry; readonly entry: Entry }> {
  assertKey(replacement.idempotencyKey);
  const reversalKey = await correctionReversalKey(replacement.idempotencyKey);
  return deps.store.inHousehold(householdId, async (tx) => {
    // A repeat has both halves; a replacement key already used by another entry (the original's own, say) would
    // otherwise reverse the original and return an old entry as the replacement, losing the change.
    const madeReversal = await tx.entryByKey(reversalKey);
    const madeEntry = await tx.entryByKey(replacement.idempotencyKey);
    if ((madeReversal === null) !== (madeEntry === null) || madeEntry?.id === entryId)
      throw new LedgerError("IDEMPOTENCY_KEY_REUSED", "This idempotency key belongs to another entry");
    const reversal = await reverseIn(tx, deps, entryId, reversalKey);
    return { reversal, entry: await postIn(tx, deps, replacement) };
  });
}

/**
 * The key of a correction's reversal, derived from the replacement's key with a fixed length (73 characters), so
 * every valid replacement key (1–200 characters) also gives a valid reversal key.
 */
async function correctionReversalKey(replacementKey: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(replacementKey));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `reversal:${hex}`;
}

/**
 * The entries of a source record and event type still in effect (FIN-12 FR 14: the one adjustment of «Оновити
 * залишок»): neither a reversal nor reversed, in the order they were recorded. Reads only.
 */
export async function liveEntries(
  deps: JournalDeps,
  householdId: string,
  source: EntrySource,
  eventType: string,
): Promise<Entry[]> {
  assertSource(source);
  if (!(EVENT_TYPES as readonly string[]).includes(eventType))
    throw new LedgerError("UNKNOWN_EVENT_TYPE", "No posting rule for this event type");
  return deps.store.inHousehold(householdId, (tx) => tx.liveEntries(source, eventType));
}

/** `liveEntries` of many records of one module in one read (NFR-04). Reads only. */
export async function liveEntriesOf(
  deps: JournalDeps,
  householdId: string,
  sourceModule: string,
  sourceIds: readonly string[],
  eventType: string,
): Promise<Entry[]> {
  for (const id of sourceIds) assertSource({ module: sourceModule, id });
  if (!(EVENT_TYPES as readonly string[]).includes(eventType))
    throw new LedgerError("UNKNOWN_EVENT_TYPE", "No posting rule for this event type");
  if (sourceIds.length === 0) return [];
  return deps.store.inHousehold(householdId, (tx) => tx.liveEntriesOf(sourceModule, sourceIds, eventType));
}

/**
 * The latest operation date of the account's entries, reversals included (FIN-01 EC4: a closing date before the
 * account's latest transaction is refused); null for an account without entries. Reads only.
 */
export async function latestOperationDate(
  deps: JournalDeps,
  householdId: string,
  accountId: string,
): Promise<string | null> {
  assertId(accountId, "UNKNOWN_ACCOUNT");
  return deps.store.inHousehold(householdId, async (tx) => {
    const [account] = await tx.accounts([accountId]);
    if (!account) throw new LedgerError("UNKNOWN_ACCOUNT", "No such account in this space");
    return tx.latestOperationDate(account.id);
  });
}

/**
 * FIN-01@main-flows FR 2: the date of the account's first entry in effect of an event type other than those given
 * (the first transaction: «Початковий залишок» is left out); null without any. Reads only; another space's account —
 * `UNKNOWN_ACCOUNT`.
 */
export async function earliestOperationDate(
  deps: JournalDeps,
  householdId: string,
  accountId: string,
  exceptEventTypes: readonly LedgerEventType[],
): Promise<string | null> {
  assertId(accountId, "UNKNOWN_ACCOUNT");
  for (const type of exceptEventTypes)
    if (!(EVENT_TYPES as readonly string[]).includes(type))
      throw new LedgerError("UNKNOWN_EVENT_TYPE", "No posting rule for this event type");
  return deps.store.inHousehold(householdId, async (tx) => {
    const [account] = await tx.accounts([accountId]);
    if (!account) throw new LedgerError("UNKNOWN_ACCOUNT", "No such account in this space");
    return tx.earliestOperationDate(account.id, exceptEventTypes);
  });
}

/**
 * Whether the account has an entry in effect — neither a reversal nor reversed — of an event type other than those
 * given (FIN-12 FR 5: «Кредит» ↔ «Кредитна картка» only without transactions; «Початковий залишок» is not one). An
 * entry corrected or deleted since does not count. Reads only; another space's account — `UNKNOWN_ACCOUNT`.
 */
export async function hasLiveEntries(
  deps: JournalDeps,
  householdId: string,
  accountId: string,
  exceptEventTypes: readonly LedgerEventType[],
): Promise<boolean> {
  assertId(accountId, "UNKNOWN_ACCOUNT");
  for (const type of exceptEventTypes)
    if (!(EVENT_TYPES as readonly string[]).includes(type))
      throw new LedgerError("UNKNOWN_EVENT_TYPE", "No posting rule for this event type");
  return deps.store.inHousehold(householdId, async (tx) => {
    const [account] = await tx.accounts([accountId]);
    if (!account) throw new LedgerError("UNKNOWN_ACCOUNT", "No such account in this space");
    return tx.hasLiveEntries(account.id, exceptEventTypes);
  });
}

/**
 * FIN-12@PoC FR 12 (accounts' merge): the entries in effect (neither a reversal nor reversed) of `eventTypes` with a
 * posting on the account, whichever module's — e.g. a closing's transfer into a merged account.
 */
export async function liveEntriesOn(
  deps: JournalDeps,
  householdId: string,
  accountId: string,
  eventTypes: readonly LedgerEventType[],
): Promise<Entry[]> {
  assertId(accountId, "UNKNOWN_ACCOUNT");
  for (const type of eventTypes)
    if (!(EVENT_TYPES as readonly string[]).includes(type))
      throw new LedgerError("UNKNOWN_EVENT_TYPE", "No posting rule for this event type");
  return deps.store.inHousehold(householdId, async (tx) => {
    const [account] = await tx.accounts([accountId]);
    if (!account) throw new LedgerError("UNKNOWN_ACCOUNT", "No such account in this space");
    return tx.liveEntriesOn(account.id, eventTypes);
  });
}

/**
 * FIN-14@accounts FR 3 (module accounts): what was debited to the account — for a card, the money put on it — after
 * `after` and up to `through` (both YYYY-MM-DD), by the entries in effect of every event type but those given.
 */
export async function debitedBetween(
  deps: JournalDeps,
  householdId: string,
  accountId: string,
  period: { readonly after: string; readonly through: string },
  exceptEventTypes: readonly LedgerEventType[],
): Promise<Money> {
  assertId(accountId, "UNKNOWN_ACCOUNT");
  assertDate(period.after);
  assertDate(period.through);
  return deps.store.inHousehold(householdId, async (tx) => {
    const [account] = await tx.accounts([accountId]);
    if (!account) throw new LedgerError("UNKNOWN_ACCOUNT", "No such account in this space");
    return Money.of(
      await tx.debitedBetween(account.id, period.after, period.through, exceptEventTypes),
      account.currency,
    );
  });
}

/**
 * A ledger account for an owner module's record (ARC-11: made by the owner's event). Idempotent per owner. With `id`
 * the account gets that id (a UUID the owner chose and stored first, so that its hand-off can open the account later,
 * ARC-04); the owner's account under another id — `ACCOUNT_CONFLICT`.
 */
export async function openAccount(
  deps: JournalDeps,
  householdId: string,
  owner: EntrySource,
  account: { readonly type: AccountType; readonly currency: string; readonly id?: string | undefined },
): Promise<LedgerAccount> {
  if (!ACCOUNT_TYPES.includes(account.type)) throw new LedgerError("INVALID_ACCOUNT", "Unknown account type");
  assertSource(owner);
  if (account.id !== undefined) assertId(account.id, "INVALID_ACCOUNT");
  const currency = currencyCode(account.currency);
  return deps.store.inHousehold(householdId, async (tx) => {
    const opened = await tx.ensureOwnedAccount(
      owner,
      { type: account.type, currency },
      account.id ?? deps.newId(),
    );
    if (
      opened.type !== account.type ||
      opened.currency !== currency ||
      (account.id !== undefined && opened.id !== account.id)
    )
      throw new LedgerError(
        "ACCOUNT_CONFLICT",
        "The owner's ledger account has another type, currency or id",
      );
    return opened;
  });
}

/**
 * The balance of an account on a date (FIN-04 FR 6, AC4): the postings of entries dated up to that date inclusive,
 * reversals included, with the sign of the account's type. With `asKnownAt`, only entries recorded by then (ARC-11).
 */
export async function balanceAt(
  deps: JournalDeps,
  householdId: string,
  accountId: string,
  date: string,
  options: { readonly asKnownAt?: string } = {},
): Promise<Money> {
  assertDate(date);
  assertId(accountId, "UNKNOWN_ACCOUNT");
  if (options.asKnownAt !== undefined) assertMoment(options.asKnownAt);
  return deps.store.inHousehold(householdId, async (tx) => {
    const [account] = await tx.accounts([accountId]);
    if (!account) throw new LedgerError("UNKNOWN_ACCOUNT", "No such account in this space");
    const asKnownAt = options.asKnownAt ?? null;
    // The cache when it can serve the question, else the postings themselves: both give the same numbers.
    const totals =
      (await tx.cachedTotals(account.id, date, asKnownAt)) ?? (await tx.totals(account.id, date, asKnownAt));
    return naturalBalance(
      account.type,
      Money.of(totals.debits, account.currency),
      Money.of(totals.credits, account.currency),
    );
  });
}

/**
 * The balances of one account at the end of each date (inclusive), in one database transaction — `balanceAt` for many
 * dates (BUD-08@PoC FR 7: a loan's debt before each month's first payment). At most 1 200 dates.
 */
export async function balancesAt(
  deps: JournalDeps,
  householdId: string,
  accountId: string,
  dates: readonly string[],
): Promise<Money[]> {
  if (dates.length > 1200) throw new RangeError("At most 1 200 dates");
  dates.forEach(assertDate);
  assertId(accountId, "UNKNOWN_ACCOUNT");
  if (dates.length === 0) return [];
  return deps.store.inHousehold(householdId, async (tx) => {
    const [account] = await tx.accounts([accountId]);
    if (!account) throw new LedgerError("UNKNOWN_ACCOUNT", "No such account in this space");
    const result: Money[] = [];
    for (const date of dates) {
      const totals =
        (await tx.cachedTotals(account.id, date, null)) ?? (await tx.totals(account.id, date, null));
      result.push(
        naturalBalance(
          account.type,
          Money.of(totals.debits, account.currency),
          Money.of(totals.credits, account.currency),
        ),
      );
    }
    return result;
  });
}

/**
 * The rebuild command of the daily balance cache (ARC-11 «Баланси і продуктивність»): every account of the space, or
 * one, rebuilt from its postings in one transaction, each under a new version (so an update that read the old
 * version retries on the rebuilt cache). A rebuild gives the same numbers as the cache it replaces.
 */
export async function rebuildBalances(
  deps: JournalDeps,
  householdId: string,
  accountId?: string,
): Promise<{ readonly accounts: number; readonly days: number }> {
  if (accountId !== undefined) assertId(accountId, "UNKNOWN_ACCOUNT");
  return deps.store.inHousehold(householdId, async (tx) => {
    const ids = await tx.accountIds(accountId ?? null);
    if (accountId !== undefined && ids.length === 0)
      throw new LedgerError("UNKNOWN_ACCOUNT", "No such account in this space");
    let days = 0;
    for (const id of ids) days += await tx.rebuildBalance(id);
    return { accounts: ids.length, days };
  });
}

/**
 * The daily integrity check (FIN-04 FR 9, FR 10, AC6; ARC-11@accounts FR 23): every space's entries are balanced, not
 * empty, every reversal exactly offsets its entry, every account's cached daily balances equal the sum of its
 * postings, and, with `sources`, every source record has its entry and no source event is stuck. It only reads. Each
 * failing check is reported once with a number only — no amounts, accounts or spaces; the user is shown nothing.
 */
export async function dailyIntegrityCheck(deps: {
  readonly store: LedgerStore;
  readonly spaces: () => Promise<readonly string[]>;
  readonly report: (check: IntegrityCheck, entries: number) => void;
  /** Spaces whose check could not run (an error in their query); reported with the count only, the rest go on. */
  readonly failed?: (spaces: number) => void;
  readonly sources?: readonly SourceEvents[];
  readonly clock?: { now(): number };
}): Promise<IntegrityFindings> {
  const total = Object.fromEntries(INTEGRITY_CHECKS.map((c) => [c, 0])) as IntegrityFindings;
  const sources = deps.sources ?? [];
  if (sources.length > 0) for (const check of SOURCE_CHECKS) total[check] = 0;
  const before = new Date((deps.clock?.now() ?? Date.now()) - HAND_OFF_GRACE_MS);
  let failed = 0;
  for (const householdId of await deps.spaces()) {
    // One space's failure does not hide the findings of the others, nor one check of a space those of another.
    let complete = true;
    try {
      const found = await deps.store.inHousehold(householdId, (tx) => tx.integrity());
      for (const check of INTEGRITY_CHECKS) total[check] += found[check];
    } catch {
      complete = false;
    }
    for (const source of sources) {
      try {
        const stuck = await source.stuckHandOffs(householdId, before);
        total["stuck-hand-off"]! += stuck;
        if (!source.expected) continue;
        let after: string | null = null;
        do {
          const page: { readonly sourceIds: readonly string[]; readonly next: string | null } =
            await source.expected(householdId, before, after, SOURCE_PAGE);
          let missing: readonly string[] = [];
          if (page.sourceIds.length > 0)
            missing = await deps.store.inHousehold(householdId, (tx) =>
              tx.unjournaled(source.module, page.sourceIds),
            );
          if (missing.length > 0) {
            // The two reads are two transactions: a row rolled back, merged or deleted between them has lost its entry
            // rightly. Only what the source still expects counts.
            const still = new Set((await source.expected(householdId, before, after, SOURCE_PAGE)).sourceIds);
            missing = missing.filter((id) => still.has(id));
          }
          total["missing-entry"]! += missing.length;
          after = page.next;
        } while (after !== null);
      } catch {
        complete = false;
      }
    }
    if (!complete) failed++;
  }
  for (const check of [...INTEGRITY_CHECKS, ...SOURCE_CHECKS])
    if ((total[check] ?? 0) > 0) deps.report(check, total[check]!);
  if (failed > 0) deps.failed?.(failed);
  return total;
}
