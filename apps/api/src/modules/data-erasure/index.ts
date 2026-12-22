// Public interface of the data-erasure module (ARC-01 FR 2). Other modules import only this file.
import { randomUUID } from "node:crypto";
import type { ErasureLog } from "../../platform/adapters/erasure-log/index.ts";
import type { ObjectStorage } from "../../platform/adapters/object-storage/index.ts";
import type { ModuleDatabase, ModuleDatabases } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import { createAccountsErasure } from "../accounts/index.ts";
import { createTransactionsErasure } from "../transactions/index.ts";
import { createTransferMatchingErasure } from "../transfer-matching/index.ts";
import { createBulkActionsErasure } from "../bulk-actions/index.ts";
import { createCategoriesErasure } from "../categories/index.ts";
import { createCategorizationErasure } from "../categorization/index.ts";
import { createBudgetErasure } from "../budget/index.ts";
import { createDebtPayoffErasure } from "../debt-payoff/index.ts";
import { createSavedViewsErasure } from "../saved-views/index.ts";
import { createReceiptsErasure } from "../receipts/index.ts";
import { createGoalsErasure } from "../goals/index.ts";
import { createImportRecipesErasure } from "../import-recipes/index.ts";
import { createImportSessionsErasure } from "../import-sessions/index.ts";
import { createFileStorageErasure } from "../file-storage/index.ts";
import { createMerchantsErasure } from "../merchants/index.ts";
import { createRecurringErasure } from "../recurring/index.ts";
import { createAuditErasure, createAuditLog } from "../audit/index.ts";
import { createSpaceErasure, type HouseholdSpaces } from "../household/index.ts";
import { createIdentityErasure } from "../identity/index.ts";
import { createLedgerErasure } from "../ledger/index.ts";
import { createReportsErasure } from "../reports/index.ts";
import { createLiabilitiesErasure } from "../liabilities/index.ts";
import {
  erasureStatus,
  reapplyErasures,
  requestErasure,
  runErasure,
  clearDataStatus,
  pendingClearSpaces,
  retryClearData,
  requestClearData,
  runClearData,
  type ErasureDeps,
} from "./application/index.ts";
import {
  CLEAR_SPACE_JOB,
  deadClearJobAt,
  requeueDeadClearJob,
  dataErasureRoutes,
  enqueueClearSpace,
  requeueDeadClearJobs,
  type ClearDataService,
} from "./adapters/index.ts";
import type { RequestState } from "./domain/index.ts";
import { logEvent } from "../../platform/telemetry/signals.ts";
import { ErasureError } from "./application/index.ts";

export const dataErasureModule = defineModule({
  name: "data-erasure",
  publishes: [],
  consumes: [],
  routes: dataErasureRoutes,
});

export { createDataErasureServices, dataErasureWorkerQueue, requeueDeadClearJobs } from "./adapters/index.ts";
export type { ClearDataRunner, ClearDataService, DataErasureServices } from "./adapters/index.ts";
export type { ClearDataState } from "./application/index.ts";
export { CLEAR_DATA_WORD } from "./domain/index.ts";

export { ErasureError } from "./application/index.ts";
export { ERASURE_DEADLINE_DAYS } from "./domain/index.ts";
export type { RequestState } from "./domain/index.ts";

/** Erasure on the person's request (NFR-12@PoC FR 3, NFR-16@PoC FR 9; ADR-0013): the owner's erasure script only. */
export interface DataErasure {
  /** Records a request for an account (by id or address) with its 30-day deadline. */
  request(subject: { readonly accountId: string } | { readonly email: string }): Promise<RequestState>;
  /** Erases everything of a recorded request; idempotent. */
  run(requestId: string): Promise<RequestState>;
  /** After a restore: applies every completed erasure again; returns how many. */
  reapply(): Promise<number>;
  /** Every request with its state, deadline and days left. */
  status(): Promise<RequestState[]>;
  /**
   * Runs a «clear all data» request (scope `space`): erases the space, gives the account a fresh space in `timeZone`
   * (needs `options.spaces`), records the completion. The account is not touched. Idempotent.
   */
  runClearData(requestId: string, timeZone: string | null): Promise<RequestState>;
  /** The spaces of «clear all data» requests still pending: the worker visits them though their record is going. */
  pendingClearSpaces(): Promise<string[]>;
}

export interface DataErasureOptions {
  /** The module pools (identity, household, bulk-actions, transactions, categorization, merchants, recurring, categories, goals, budget, debt-payoff, saved-views, receipts, import-recipes, import-sessions, file-storage, accounts, liabilities, audit — the platform log). */
  readonly databases: Pick<ModuleDatabases, "for">;
  /** The erasure pools of audit and ledger (`withErasureDatabases`, platform/db/erasure-db.ts). */
  readonly erasureDatabases: Pick<ModuleDatabases, "for">;
  /** The erasure log outside the main database (`erasureLog`, platform/adapters/erasure-log). */
  readonly log: ErasureLog;
  /** The object storage of stored files (`platform/adapters/object-storage`, the one the API process uses). */
  readonly objects: ObjectStorage;
  /** The household module's spaces: the fresh space after «clear all data». Without it `runClearData` refuses. */
  readonly spaces?: Pick<HouseholdSpaces, "ensureFirstSpace">;
  readonly now?: () => number;
}

export function createDataErasure(options: DataErasureOptions): DataErasure {
  const audit = createAuditLog(options.databases.for("audit"));
  const platformEntry = (requestId: string, field: string, after: string) =>
    audit.recordPlatform({
      actor: { kind: "system" },
      channel: "system",
      entity: { type: "data-erasure.request", id: requestId },
      action: field === "dueAt" ? "create" : "update",
      changes: [{ field, before: null, after, sensitive: false }],
    });
  const identity = createIdentityErasure({ db: options.databases.for("identity"), audit });
  const deps: ErasureDeps = {
    log: options.log,
    identity,
    ...(options.spaces
      ? {
          freshSpace: {
            create: async (accountId: string, timeZone: string | null) => {
              const displayName = await identity.displayNameOf(accountId);
              // The account is erased meanwhile (the owner's script): nothing to give a space to.
              if (displayName === null) return;
              await options.spaces!.ensureFirstSpace({ accountId, displayName, timeZone });
            },
          },
        }
      : {}),
    spaces: createSpaceErasure(options.databases.for("household"), audit),
    transactions: createTransactionsErasure(options.databases.for("transactions")),
    transferMatching: createTransferMatchingErasure(options.databases.for("transfer-matching")),
    bulkActions: createBulkActionsErasure(options.databases.for("bulk-actions")),
    categories: createCategoriesErasure(options.databases.for("categories")),
    categorization: createCategorizationErasure(options.databases.for("categorization")),
    goals: createGoalsErasure(options.databases.for("goals")),
    reports: createReportsErasure(options.databases.for("reports")),
    budget: createBudgetErasure(options.databases.for("budget")),
    debtPayoff: createDebtPayoffErasure(options.databases.for("debt-payoff")),
    savedViews: createSavedViewsErasure(options.databases.for("saved-views")),
    receipts: createReceiptsErasure(options.databases.for("receipts")),
    importRecipes: createImportRecipesErasure(options.databases.for("import-recipes")),
    importSessions: createImportSessionsErasure(options.databases.for("import-sessions")),
    fileStorage: createFileStorageErasure(options.databases.for("file-storage"), options.objects),
    merchants: createMerchantsErasure(options.databases.for("merchants")),
    recurring: createRecurringErasure(options.databases.for("recurring")),
    accounts: createAccountsErasure(options.databases.for("accounts")),
    liabilities: createLiabilitiesErasure(options.databases.for("liabilities")),
    ledger: createLedgerErasure(options.erasureDatabases.for("ledger")),
    audit: createAuditErasure(options.erasureDatabases.for("audit")),
    platformAudit: {
      requestRecorded: async (requestId, dueAt) => void (await platformEntry(requestId, "dueAt", dueAt)),
      requestCompleted: async (requestId, kind) =>
        void (await platformEntry(requestId, "state", kind === "run" ? "completed" : "reapplied")),
      spaceStep: async (householdId, step, reason = "erasure-request") =>
        void (await audit.recordPlatform({
          actor: { kind: "system" },
          channel: "system",
          entity: { type: step, id: householdId },
          action: "delete",
          changes: [{ field: "reason", before: null, after: reason, sensitive: false }],
        })),
    },
    newId: randomUUID,
    now: options.now ?? Date.now,
  };
  return {
    request: (subject) => requestErasure(deps, subject),
    run: (requestId) => runErasure(deps, requestId),
    reapply: () => reapplyErasures(deps),
    status: () => erasureStatus(deps),
    runClearData: (requestId, timeZone) => runClearData(deps, requestId, { timeZone }),
    pendingClearSpaces: () => pendingClearSpaces(deps),
  };
}

export interface ClearDataOptions {
  /** The household, identity and audit pools (the API process's own roles: no erasure role is needed to record a request). */
  readonly databases: Pick<ModuleDatabases, "for">;
  readonly log: ErasureLog;
  /** Session → account → space, and the step-up (module identity's services, wired in src/main.ts). */
  readonly session: {
    account(token: string): Promise<{ readonly accountId: string } | null>;
    membership(accountId: string): Promise<{ readonly householdId: string; readonly role: string } | null>;
    spendStepUp(token: string, stepUpToken: string): Promise<"used" | "step-up-required" | "none">;
  };
  readonly now?: () => number;
}

/**
 * The API side of «clear all data» (NFR-12 / ACC-07): records the request in the erasure log (and the platform log) and
 * puts the run in the data-erasure queue of the space; the worker erases (it alone gets the erasure roles).
 */
export function createClearData(options: ClearDataOptions): ClearDataService {
  const audit = createAuditLog(options.databases.for("audit"));
  const spaces = createSpaceErasure(options.databases.for("household"), audit);
  const queue = options.databases.for("data-erasure");
  const deps = {
    log: options.log,
    spaces,
    platformAudit: {
      requestRecorded: async (requestId: string, dueAt: string) =>
        void (await audit.recordPlatform({
          actor: { kind: "system" },
          channel: "system",
          entity: { type: "data-erasure.request", id: requestId },
          action: "create",
          changes: [{ field: "dueAt", before: null, after: dueAt, sensitive: false }],
        })),
    },
    newId: randomUUID,
    now: options.now ?? Date.now,
  };
  return {
    async caller(token) {
      const account = await options.session.account(token);
      if (!account) return null;
      return { accountId: account.accountId, space: await options.session.membership(account.accountId) };
    },
    async check(caller) {
      const own = (await spaces.spacesOf(caller.accountId)).find((s) => s.householdId === caller.householdId);
      if (!own) throw new ErasureError("SPACE_NOT_FOUND");
      if (own.members > 1) throw new ErasureError("SPACE_SHARED");
    },
    spendStepUp: (token, stepUpToken) => options.session.spendStepUp(token, stepUpToken),
    async start(caller) {
      const timeZone = await spaces.timeZoneOf(caller.householdId);
      const request = await requestClearData(deps, caller);
      // Keyed by the request: a repeat while it runs is the same job; a job lost with a crash after the record is
      // put back by the next press (the pending request is returned and its key enqueued again).
      await queue.inHousehold(caller.householdId, (q) =>
        enqueueClearSpace(q, { requestId: request.requestId, timeZone }),
      );
      return request;
    },
    clearing: (householdId) =>
      queue.inHousehold(householdId, async (q) => {
        const { rowCount } = await q.query(
          `SELECT 1 FROM jobs WHERE household_id = $1 AND name = $2 AND state <> 'done' LIMIT 1`,
          [householdId, CLEAR_SPACE_JOB.name],
        );
        return (rowCount ?? 0) > 0;
      }),
    status: (accountId) =>
      clearDataStatus({ log: options.log, now: options.now ?? Date.now }, accountId, async (request) => {
        for (const householdId of request.householdIds) {
          const at = await deadClearJobAt(queue, householdId, request.requestId);
          if (at !== null) return at;
        }
        return null;
      }),
    async retry(accountId) {
      await retryClearData({ log: options.log, now: options.now ?? Date.now }, accountId, async (request) => {
        let back = 0;
        for (const householdId of request.householdIds)
          back += await requeueDeadClearJob(queue, householdId, request.requestId);
        return back;
      });
    },
  };
}

/** The spaces of pending «clear all data» requests, from the log alone (the worker and the scheduler visit them). */
export async function pendingClearDataSpaces(
  log: ErasureLog,
  now: () => number = Date.now,
): Promise<string[]> {
  // The worker asks this on every pass for every space of the system: a log that cannot be read (the live one is not
  // built, ADR-0013; no request can have been recorded in it) must not fail the pass of all the other modules' jobs.
  // It is never silent: a pending clearing that is not visited leaves a warning (security review #1283, B2).
  try {
    return await pendingClearSpaces({ log, now });
  } catch (error) {
    logEvent("data_erasure.log_unavailable", "warn", {
      "ws.module": "data-erasure",
      "error.type": error instanceof Error ? error.name : "unknown",
    });
    return [];
  }
}

/**
 * The scheduler's daily recovery (ARC-04 FR 4): dead «clear all data» jobs go back in the queue. The spaces come from
 * the log, because the space of a run that died after its key went is no longer in the household list.
 */
export function createClearDataRecovery(db: ModuleDatabase, log: ErasureLog): { run(): Promise<number> } {
  return {
    async run() {
      let requeued = 0;
      for (const householdId of await pendingClearDataSpaces(log))
        requeued += await requeueDeadClearJobs(db, householdId);
      return requeued;
    },
  };
}
