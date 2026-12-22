// Public interface of the liabilities module (ARC-01 FR 2). Other modules import only this file.
import { randomUUID } from "node:crypto";
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import type { AuditLog } from "../audit/index.ts";
import type { WorkerQueue } from "../../platform/queue/index.ts";
import { logEvent } from "../../platform/telemetry/signals.ts";
import {
  eraseHouseholdLiabilities,
  HAND_OFF_JOB,
  liabilitiesTx,
  liabilitiesWorkerQueue,
  requeueDeadHandOffs,
} from "./adapters/index.ts";
import {
  applyHandOff,
  changeLiabilityKind,
  changeLiabilityTerms,
  liabilityTermsHistories,
  liabilityTermsHistory,
  recordCardStatement,
  registerLiability,
  type ChangeKindResult,
  type ChangeTermsResult,
  type Handed,
  type LiabilitiesTx,
  type Liability,
  type LiabilityAudit,
  type LiabilityHandOff,
  type RecordStatementResult,
  type RegisterResult,
} from "./application/index.ts";
import {
  termsOn,
  type CardStatement,
  type LiabilityKind,
  type LiabilityTermsInput,
  type TermsChangeInput,
  type TermsPeriod,
} from "./domain/index.ts";

export const liabilitiesModule = defineModule({
  name: "liabilities",
  publishes: [],
  consumes: [],
});

export {
  availableCredit,
  CHANGEABLE_TERMS,
  checkStatement,
  checkTerms,
  checkTermsChange,
  GRACE_PERIOD_MAX_DAYS,
  LIABILITY_KINDS,
  parseAnnualRate,
  parseTypedAmount,
  STATEMENT_STATES,
  statementStatus,
  termsMissing,
  utilisationPercent,
} from "./domain/index.ts";
export type {
  CardStatement,
  CardStatementInput,
  StatementIssue,
  StatementState,
  LiabilityKind,
  LiabilityTerms,
  LiabilityTermsInput,
  TermsChangeInput,
  TermsIssue,
  TermsPeriod,
} from "./domain/index.ts";
export type {
  ChangeKindResult,
  ChangeTermsResult,
  Liability,
  RecordStatementResult,
  RegisterResult,
} from "./application/index.ts";

/** Liabilities of a space (FIN-01@PoC FR 2, FR 16): every call is bound to one space. */
export interface Liabilities {
  /**
   * The liability of an account (a loan or a credit card of `accounts`) with its terms, audited as created by
   * `actorAccountId`. Idempotent per account: a second call returns the liability there and writes nothing. The audit
   * entry follows the commit (ARC-04 FR 2): right away, or from the liabilities queue if that fails.
   */
  register(
    householdId: string,
    input: {
      readonly actorAccountId: string;
      readonly accountId: string;
      readonly terms: LiabilityTermsInput;
    },
  ): Promise<RegisterResult>;
  /** The liability of an account, or null. */
  forAccount(householdId: string, accountId: string): Promise<Liability | null>;
  /**
   * `forAccount` of many accounts in one read, by account id; an account without a liability has no entry (NFR-04: no
   * N+1).
   */
  forAccounts(householdId: string, accountIds: readonly string[]): Promise<ReadonlyMap<string, Liability>>;
  /**
   * «Кредит» ↔ «Кредитна картка» (FIN-12@PoC FR 5): the account's liability takes the new kind, keeping the terms that
   * kind may have; audited as changed by `actorAccountId` after the commit (as `register`). The same kind again writes
   * nothing.
   */
  changeKind(
    householdId: string,
    input: {
      readonly actorAccountId: string;
      readonly accountId: string;
      readonly kind: LiabilityKind;
      /** `today(space)` of the caller (YYYY-MM-DD), read before any lock: the date the new terms apply from. */
      readonly today: string;
    },
  ): Promise<ChangeKindResult>;
  /**
   * «Реквізити» (FIN-12@PoC FR 4, AC10): a loan's rate and monthly payment or a card's credit limit, applying from
   * `validFrom` (the caller's today, YYYY-MM-DD; never before a change already recorded). A field left out is not
   * changed; null clears the limit. The terms before are kept in the dated history (`termsHistory`). Audited as changed
   * by `actorAccountId` after the commit (as `register`); the same terms again write nothing.
   */
  changeTerms(
    householdId: string,
    input: {
      readonly actorAccountId: string;
      readonly accountId: string;
      readonly change: TermsChangeInput;
      readonly validFrom: string;
    },
  ): Promise<ChangeTermsResult>;
  /**
   * The statement of the account's credit card (FIN-14@accounts FR 3), checked with `checkStatement`; `not-found`
   * without a card's liability. Audited by `actorAccountId` after the commit; the same figures again write nothing.
   */
  recordStatement(
    householdId: string,
    input: { readonly actorAccountId: string; readonly accountId: string; readonly statement: CardStatement },
  ): Promise<RecordStatementResult>;
  /** The latest statement of each of these cards that has one, by account id. */
  latestStatements(
    householdId: string,
    accountIds: readonly string[],
  ): Promise<ReadonlyMap<string, CardStatement>>;
  /**
   * The dated history of the account's liability terms (FIN-12@PoC AC10): periods by date (`validFrom` null — since the
   * registration), the last one in effect now; null without a liability.
   */
  termsHistory(householdId: string, accountId: string): Promise<readonly TermsPeriod<Liability>[] | null>;
  /** `termsHistory` of many accounts in one read, by account id; an account without a liability has no entry. */
  termsHistories(
    householdId: string,
    accountIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly TermsPeriod<Liability>[]>>;
  /** The terms in effect on a date (YYYY-MM-DD; FIN-12@PoC AC10), or null without a liability. */
  termsOn(householdId: string, accountId: string, date: string): Promise<Liability | null>;
}

/** The hand-off's entry in the space's own log (П-10): amounts and rates are not personal data, nothing is masked. */
function liabilityAudit(audit: Pick<AuditLog, "record">): LiabilityAudit {
  return {
    async record(householdId, handOff, key) {
      await audit.record(householdId, {
        actor: { kind: "user", id: handOff.actorAccountId },
        channel: "web",
        entity: { type: "liabilities.liability", id: handOff.liabilityId },
        action: handOff.action,
        changes: handOff.changes.map((c) => ({ ...c, sensitive: false })),
        key,
      });
    },
  };
}

/**
 * ARC-04 FR 2: the audit entry of a committed change, right away — after the liabilities transaction. A failure is no
 * failure of the call: the change is made and its job is in the liabilities queue, so the worker writes the entry.
 * Logged as `liabilities.hand_off_deferred` (WARN, the error class only).
 */
async function handOffNow(
  audit: LiabilityAudit,
  householdId: string,
  handOff: LiabilityHandOff | null,
): Promise<void> {
  if (handOff === null) return;
  try {
    await applyHandOff(audit, householdId, handOff);
  } catch (error) {
    logEvent("liabilities.hand_off_deferred", "warn", {
      "ws.module": "liabilities",
      "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
    });
  }
}

/**
 * `db` is the liabilities module's own database (`ModuleDatabases.for("liabilities")`). A kind change's terms are dated
 * by the `today(space)` its caller passes (read outside this module's transaction; П-27), never by a clock here.
 */
export function createLiabilities(db: ModuleDatabase, audit: Pick<AuditLog, "record">): Liabilities {
  const deps = { newId: randomUUID };
  const history = (householdId: string, accountId: string) =>
    db.inHousehold(householdId, (q) => liabilityTermsHistory(liabilitiesTx(q), householdId, accountId));
  const log = liabilityAudit(audit);
  const handed = async <R>(householdId: string, work: (tx: LiabilitiesTx) => Promise<Handed<R>>) => {
    const { result, handOff } = await db.inHousehold(householdId, (q) => work(liabilitiesTx(q)));
    await handOffNow(log, householdId, handOff);
    return result;
  };
  return {
    register: (householdId, input) =>
      handed(householdId, (tx) => registerLiability(deps, tx, householdId, input)),
    forAccount: (householdId, accountId) =>
      db.inHousehold(householdId, (q) => liabilitiesTx(q).byAccount(householdId, accountId)),
    forAccounts: (householdId, accountIds) =>
      db.inHousehold(householdId, async (q) => {
        const found = await liabilitiesTx(q).byAccounts(householdId, accountIds);
        return new Map(found.map((l) => [l.accountId, l]));
      }),
    termsHistories: (householdId, accountIds) =>
      db.inHousehold(householdId, (q) => liabilityTermsHistories(liabilitiesTx(q), householdId, accountIds)),
    changeKind: (householdId, input) =>
      handed(householdId, (tx) => changeLiabilityKind(deps, tx, householdId, input)),
    changeTerms: (householdId, input) =>
      handed(householdId, (tx) => changeLiabilityTerms(deps, tx, householdId, input)),
    recordStatement: (householdId, input) =>
      handed(householdId, (tx) => recordCardStatement(deps, tx, householdId, input)),
    latestStatements: (householdId, accountIds) =>
      db.inHousehold(householdId, (q) => liabilitiesTx(q).latestStatements(householdId, accountIds)),
    termsHistory: history,
    async termsOn(householdId, accountId, date) {
      const periods = await history(householdId, accountId);
      return periods === null ? null : termsOn(periods, date);
    },
  };
}

/** The liabilities queue's job (ARC-04): the audit entry of a registered liability or a kind change. */
export { HAND_OFF_JOB };

/**
 * The worker's liabilities queue (ARC-04 FR 2, FR 3; src/wiring.ts): the hand-off jobs in the liabilities schema,
 * written with the same audit log as the calls' — `db` the liabilities database.
 */
export function createLiabilitiesWorkerQueue(
  db: ModuleDatabase,
  audit: Pick<AuditLog, "record">,
): WorkerQueue {
  return liabilitiesWorkerQueue(db, liabilityAudit(audit));
}

/**
 * The scheduler's daily recovery of the hand-off (ARC-04 FR 2–4; src/wiring.ts): puts the hand-off jobs the worker gave
 * up on back in the liabilities queue, so no liability stays without its audit entry for good. Returns how many jobs
 * went back. Idempotent.
 */
export function createLiabilitiesHandOffRecovery(
  db: ModuleDatabase,
  households: () => Promise<readonly string[]>,
): { run(): Promise<number> } {
  return {
    async run() {
      let requeued = 0;
      for (const householdId of await households()) requeued += await requeueDeadHandOffs(db, householdId);
      return requeued;
    },
  };
}

/** Erasure of a space's liabilities (NFR-12@PoC FR 3): the owner's erasure script only (module data-erasure). */
export interface LiabilitiesErasure {
  /** Deletes every liability of the space and the queue rows (ARC-04). Idempotent. */
  eraseHousehold(householdId: string): Promise<{ readonly liabilities: number; readonly jobs: number }>;
}

/** `db` is the liabilities module's own database (`ModuleDatabases.for("liabilities")`). */
export function createLiabilitiesErasure(db: ModuleDatabase): LiabilitiesErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdLiabilities(db, householdId) };
}
