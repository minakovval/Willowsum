// Public interface of the ledger module (ARC-01 FR 2). Other modules import only this file.
import { randomUUID } from "node:crypto";
import type { Money } from "@willowsum/domain-kernel";
import { systemClock } from "../../platform/adapters/index.ts";
import type { MailSender } from "../../platform/adapters/mail/index.ts";
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import {
  databaseIntegrityAlertStore,
  databaseLedgerStore,
  eraseHouseholdJournal,
  integrityAlertMail,
  logIntegrityAlertEvent,
  logIntegrityCheckFailed,
  logIntegrityViolation,
} from "./adapters/index.ts";
import {
  alertIntegrityFindings,
  balanceAt,
  debitedBetween,
  balancesAt,
  balancesOn,
  latestLiveDates,
  correct,
  dailyIntegrityCheck,
  hasLiveEntries,
  liveEntriesOn,
  latestOperationDate,
  earliestOperationDate,
  liveEntries,
  openAccount,
  post,
  rebuildBalances,
  reverse,
  type Entry,
  type BalanceRequest,
  type EntrySource,
  type IntegrityAlertEvent,
  type IntegrityCheck,
  type IntegrityFindings,
  type LedgerAccount,
  type PostInput,
  type SourceEvents,
} from "./application/index.ts";
import type { AccountType, LedgerEventType } from "./domain/index.ts";
import { entryRecorded } from "./events.ts";

export const ledgerModule = defineModule({
  name: "ledger",
  publishes: [entryRecorded],
  consumes: [],
});

export {
  ACCOUNT_TYPES,
  conversionDifference,
  EVENT_TYPES,
  LedgerError,
  MAX_LEGS,
  POSTING_LEGS,
  RULES_VERSION,
  SERVICE_ACCOUNTS,
} from "./domain/index.ts";
export type {
  AccountType,
  EntryConversion,
  EventLeg,
  LedgerEvent,
  LedgerEventType,
  ServiceAccount,
} from "./domain/index.ts";
export { HAND_OFF_GRACE_MS, INTEGRITY_CHECKS, SOURCE_CHECKS } from "./application/index.ts";
export { entryRecorded, type EntryRecorded } from "./events.ts";
export type {
  Entry,
  BalanceRequest,
  EntryLeg,
  EntrySource,
  IntegrityAlertEvent,
  IntegrityCheck,
  IntegrityFindings,
  LedgerAccount,
  PostInput,
  SourceCheck,
  SourceEvents,
  StoredPosting,
} from "./application/index.ts";

/** The double-entry journal of the spaces (FIN-04@PoC, ARC-11; ADR-0011). Every call is bound to one space. */
export interface Ledger {
  /**
   * The ledger account of an owner module's record (a cash account, an asset, a liability). Idempotent per owner.
   * `id`: the id the owner chose for it beforehand (ARC-04 hand-off); the owner's account under another id is
   * `ACCOUNT_CONFLICT`.
   */
  openAccount(
    householdId: string,
    owner: EntrySource,
    account: { readonly type: AccountType; readonly currency: string; readonly id?: string | undefined },
  ): Promise<LedgerAccount>;
  /** Posts an event as one balanced posting set, atomically; a repeated idempotency key returns the entry made. */
  post(householdId: string, input: PostInput): Promise<Entry>;
  /** Offsets an entry with a reversal (deleting its event). */
  reverse(householdId: string, entryId: string, idempotencyKey: string): Promise<Entry>;
  /** Reversal of the entry and the replacement entry, in one transaction (changing its event). */
  correct(
    householdId: string,
    entryId: string,
    replacement: PostInput,
  ): Promise<{ readonly reversal: Entry; readonly entry: Entry }>;
  /**
   * The source record's entries of one event type that are still in effect — neither a reversal nor reversed — in
   * the order they were recorded (e.g. the one adjustment of «Оновити залишок», FIN-12 FR 14).
   */
  liveEntries(householdId: string, source: EntrySource, eventType: LedgerEventType): Promise<Entry[]>;
  /** The latest operation date of the account's entries (reversals included), or null without any. */
  latestOperationDate(householdId: string, accountId: string): Promise<string | null>;
  /**
   * FIN-01@main-flows FR 2: the earliest operation date of the account's entries in effect (neither a reversal nor
   * reversed) of an event type other than those given — the date of its first transaction, «Початковий залишок» left
   * out; null without any.
   */
  earliestOperationDate(
    householdId: string,
    accountId: string,
    exceptEventTypes: readonly LedgerEventType[],
  ): Promise<string | null>;
  /**
   * Whether the account has an entry in effect (neither a reversal nor reversed) of an event type other than those
   * given — e.g. a transaction besides «Початковий залишок» (FIN-12 FR 5).
   */
  hasLiveEntries(
    householdId: string,
    accountId: string,
    exceptEventTypes: readonly LedgerEventType[],
  ): Promise<boolean>;
  /**
   * FIN-12 FR 12: the entries in effect (neither a reversal nor reversed) of the event types given with a posting on
   * the account, whichever module made them — e.g. a closing's transfer into an account being merged.
   */
  liveEntriesOn(
    householdId: string,
    accountId: string,
    eventTypes: readonly LedgerEventType[],
  ): Promise<Entry[]>;
  /**
   * FIN-14@accounts FR 3: what was debited to the account (for a card, the money put on it) by entries in effect dated
   * after `period.after` and up to `period.through`, of any event type but those given.
   */
  debitedBetween(
    householdId: string,
    accountId: string,
    period: { readonly after: string; readonly through: string },
    exceptEventTypes: readonly LedgerEventType[],
  ): Promise<Money>;
  /**
   * The balance of an account on a date (inclusive); `asKnownAt` limits it to entries recorded by then. Served from
   * the daily balance cache when it can answer, else from the postings: the same numbers either way.
   */
  balanceAt(
    householdId: string,
    accountId: string,
    date: string,
    options?: { readonly asKnownAt?: string },
  ): Promise<Money>;
  /**
   * The balances of one account at the end of each date (inclusive) in one database transaction, in the order given
   * (BUD-08@PoC FR 7, module cashflow); at most 1 200 dates. Another space's account is `UNKNOWN_ACCOUNT`.
   */
  balancesAt(householdId: string, accountId: string, dates: readonly string[]): Promise<Money[]>;
  /**
   * `balanceAt` for many accounts, each at its own date, in the order asked, with a number of statements that does not
   * depend on how many are asked (NFR-04: no N+1); another space's account is `UNKNOWN_ACCOUNT`.
   */
  balancesOn(householdId: string, requests: readonly BalanceRequest[]): Promise<Money[]>;
  /** The operation date of the last of `liveEntries` of each source record of a module that has one, in one read. */
  latestLiveDates(
    householdId: string,
    sourceModule: string,
    sourceIds: readonly string[],
    eventType: LedgerEventType,
  ): Promise<ReadonlyMap<string, string>>;
  /**
   * The rebuild command of the daily balance cache (ARC-11): every account of the space, or the one given, rebuilt
   * from its postings in one transaction; the numbers of accounts and of cached days.
   */
  rebuildBalances(
    householdId: string,
    accountId?: string,
  ): Promise<{ readonly accounts: number; readonly days: number }>;
}

/** `db` is the ledger module's own database (`ModuleDatabases.for("ledger")`). */
export function createLedger(db: ModuleDatabase): Ledger {
  const deps = { store: databaseLedgerStore(db), newId: randomUUID };
  return {
    openAccount: (householdId, owner, account) => openAccount(deps, householdId, owner, account),
    post: (householdId, input) => post(deps, householdId, input),
    reverse: (householdId, entryId, key) => reverse(deps, householdId, entryId, key),
    correct: (householdId, entryId, replacement) => correct(deps, householdId, entryId, replacement),
    latestOperationDate: (householdId, accountId) => latestOperationDate(deps, householdId, accountId),
    earliestOperationDate: (householdId, accountId, except) =>
      earliestOperationDate(deps, householdId, accountId, except),
    liveEntries: (householdId, source, eventType) => liveEntries(deps, householdId, source, eventType),
    hasLiveEntries: (householdId, accountId, except) => hasLiveEntries(deps, householdId, accountId, except),
    liveEntriesOn: (householdId, accountId, types) => liveEntriesOn(deps, householdId, accountId, types),
    debitedBetween: (householdId, accountId, period, except) =>
      debitedBetween(deps, householdId, accountId, period, except),
    balanceAt: (householdId, accountId, date, options) =>
      balanceAt(deps, householdId, accountId, date, options),
    balancesAt: (householdId, accountId, dates) => balancesAt(deps, householdId, accountId, dates),
    balancesOn: (householdId, requests) => balancesOn(deps, householdId, requests),
    latestLiveDates: (householdId, sourceModule, sourceIds, eventType) =>
      latestLiveDates(deps, householdId, sourceModule, sourceIds, eventType),
    rebuildBalances: (householdId, accountId) => rebuildBalances(deps, householdId, accountId),
  };
}

/** The alert letter of the daily integrity check (owner decision 2026-11-12: PoC alerts are letters from the app). */
export interface LedgerIntegrityAlerts {
  /**
   * The app's mail adapter and the product owner's address (`WS_ALERT_EMAIL`). Without it a discrepancy is only
   * logged, with an «error» event that no letter could go out.
   */
  readonly alertMail?: { readonly mail: MailSender; readonly to: string };
  /** The time of a claim; the system clock unless a test passes its own. */
  readonly clock?: { now(): number };
  readonly report?: (event: IntegrityAlertEvent) => void;
}

/**
 * The scheduler's daily integrity check (FIN-04 FR 9, FR 10, AC6; ARC-11@accounts FR 23). `spaces` lists every space
 * (the household module), `sources` the modules whose events become entries; a failed check goes to the server log as an «error» event without amounts or account names. With
 * `alerts`, a discrepancy also sends the one letter of its period to the product owner (kinds and counts only).
 * Without `alerts` the check only reads: the owner's on-demand run (`pnpm local:integrity`,
 * `scripts/ledger-integrity.ts`) passes a read-only transaction runner instead of the module's pool.
 */
export function createLedgerIntegrityCheck(
  db: Pick<ModuleDatabase, "inHousehold" | "transaction">,
  spaces: () => Promise<readonly string[]>,
  report: (check: IntegrityCheck, entries: number) => void = logIntegrityViolation,
  failed: (spaces: number) => void = logIntegrityCheckFailed,
  alerts?: LedgerIntegrityAlerts,
  sources?: readonly SourceEvents[],
): { run(): Promise<IntegrityFindings> } {
  const store = databaseLedgerStore(db);
  const alertDeps = alerts && {
    store: databaseIntegrityAlertStore(db),
    clock: alerts.clock ?? systemClock,
    report: alerts.report ?? logIntegrityAlertEvent,
    ...(alerts.alertMail ? { alert: integrityAlertMail(alerts.alertMail) } : {}),
  };
  return {
    async run() {
      let failedSpaces = 0;
      const findings = await dailyIntegrityCheck({
        store,
        spaces,
        report,
        ...(sources ? { sources } : {}),
        ...(alerts?.clock ? { clock: alerts.clock } : {}),
        failed: (n) => {
          failedSpaces = n;
          failed(n);
        },
      });
      if (alertDeps) await alertIntegrityFindings(alertDeps, findings, failedSpaces);
      return findings;
    },
  };
}

/** Erasure of a space's journal (NFR-12@PoC FR 3, ARC-11 «Видалення даних»; ADR-0013): the owner's erasure script only. */
export interface LedgerErasure {
  /**
   * Deletes the space's postings, rates of cross-currency entries, entries, accounts, queue rows (events, jobs) and
   * balance cache in one transaction. Repeating it deletes nothing.
   */
  eraseHousehold(householdId: string): Promise<{
    readonly postings: number;
    readonly conversions: number;
    readonly entries: number;
    readonly accounts: number;
    readonly events: number;
    readonly jobs: number;
    readonly balanceDays: number;
    readonly balanceAccounts: number;
  }>;
}

/** `db` is ledger's erasure database (`withErasureDatabases(…).for("ledger")`, role `ws_era_ledger`). */
export function createLedgerErasure(db: ModuleDatabase): LedgerErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdJournal(db, householdId) };
}
