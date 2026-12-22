import { erasureDueAt, requestStates, type ErasureRecord, type RequestState } from "../domain/index.ts";

/**
 * Erasure on the person's request (NFR-12@PoC FR 3, NFR-16@PoC FR 9; ADR-0013 option A). The product owner accepts a
 * request (`request`), which is recorded in the erasure log outside the main database with its 30-day deadline, then
 * runs it (`run`). A run ends the account first (its sessions go with it, so nothing new is written), then erases each
 * of its spaces — journal, the space's log, and last the space's key with its record — and records the completion in
 * the log. `reapply` runs every completed request again after a restore from a copy. Every step is idempotent.
 */

/** The ports a run uses; each is a module's public erasure interface (adapters wired in ../index.ts). */
export interface ErasureDeps {
  readonly log: {
    append(record: ErasureRecord): Promise<void>;
    records(): Promise<readonly ErasureRecord[]>;
  };
  readonly identity: {
    accountIdByEmail(email: string): Promise<string | null>;
    eraseAccount(accountId: string): Promise<boolean>;
  };
  readonly spaces: {
    spacesOf(accountId: string): Promise<readonly { householdId: string; members: number }[]>;
    /** The check before anything is erased, under the account's and the spaces' locks (ACC-08@accounts FR 10). */
    gate(input: {
      readonly accountId: string;
      readonly ownedOnly: boolean;
      readonly only?: readonly string[];
      readonly mode: "check" | "request" | "run";
    }): Promise<
      | { readonly kind: "ok"; readonly householdIds: readonly string[] }
      | { readonly kind: "held" }
      | { readonly kind: "shared" }
    >;
    /** Is the space, or a member of it, under legal hold (NFR-12@accounts FR 6)? */
    held(householdId: string): Promise<boolean>;
    /** Takes back the marks of a request that was not recorded. */
    release(accountId: string): Promise<void>;
    eraseSpace(householdId: string): Promise<{ keyDestroyed: boolean }>;
  };
  readonly accounts: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly transactions: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly transferMatching: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly bulkActions: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly categories: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly categorization: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly merchants: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly goals: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly reports: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly budget: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly recurring: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly debtPayoff: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly savedViews: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly importRecipes: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly importSessions: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly fileStorage: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly liabilities: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly ledger: { eraseHousehold(householdId: string): Promise<unknown> };
  readonly audit: { eraseHousehold(householdId: string): Promise<unknown> };
  /** The platform log: the request and its completion (ids only). */
  readonly platformAudit: {
    requestRecorded(requestId: string, dueAt: string): Promise<void>;
    requestCompleted(requestId: string, kind: "run" | "reapply" | "held"): Promise<void>;
    /** A step that deletes rows of a space, recorded before it runs (ids only). */
    spaceStep(
      householdId: string,
      step:
        | "bulk-actions.records"
        | "transactions.records"
        | "transfer-matching.records"
        | "categorization.records"
        | "merchants.records"
        | "recurring.records"
        | "categories.records"
        | "goals.records"
        | "reports.records"
        | "budget.records"
        | "debt-payoff.records"
        | "saved-views.records"
        | "import-recipes.records"
        | "import-sessions.records"
        | "file-storage.files"
        | "accounts.records"
        | "liabilities.records"
        | "ledger.journal"
        | "audit.log",
      reason?: SpaceStepReason,
    ): Promise<void>;
  };
  readonly newId: () => string;
  readonly now: () => number;
}

/** Why a space's rows go: the owner's erasure script, its sweep after the key, or the person's «clear all data». */
export type SpaceStepReason = "erasure-request" | "erasure-sweep" | "user-request";

export class ErasureError extends Error {
  readonly code:
    | "ACCOUNT_NOT_FOUND"
    | "SPACE_SHARED"
    | "REQUEST_NOT_FOUND"
    | "SPACE_NOT_FOUND"
    | "NOT_CLEAR_DATA"
    | "NOTHING_TO_RETRY"
    | "LEGAL_HOLD";
  constructor(code: ErasureError["code"]) {
    super(`Erasure: ${code}`);
    this.name = "ErasureError";
    this.code = code;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Records a request for the account (by id or address). A space shared with another member is not erased with one
 * person's account (never the case in PoC: one person per space) — refused, nothing recorded. A pending request for
 * the same account is returned instead of a second one.
 */
export async function requestErasure(
  deps: ErasureDeps,
  subject: { readonly accountId: string } | { readonly email: string },
): Promise<RequestState> {
  const accountId =
    "accountId" in subject
      ? UUID_RE.test(subject.accountId)
        ? subject.accountId
        : null
      : await deps.identity.accountIdByEmail(subject.email);
  if (!accountId) throw new ErasureError("ACCOUNT_NOT_FOUND");
  const now = deps.now();
  const open = requestStates(await deps.log.records(), now).find(
    (r) => r.scope === "account" && r.accountId === accountId && r.state === "pending",
  );
  if (open) return open;
  const spaces = await deps.spaces.spacesOf(accountId);
  if (spaces.some((s) => s.members > 1)) throw new ErasureError("SPACE_SHARED");
  const record: ErasureRecord = {
    kind: "requested",
    requestId: deps.newId(),
    accountId,
    householdIds: spaces.map((s) => s.householdId),
    at: new Date(now).toISOString(),
    dueAt: new Date(erasureDueAt(now)).toISOString(),
  };
  await deps.log.append(record);
  await deps.platformAudit.requestRecorded(record.requestId, record.dueAt);
  return requestStates([record], now)[0]!;
}

/**
 * Erases one space's data and the space itself (the loop of both scopes). `reason` is the platform log's: an
 * erasure request of the owner's script, or the person's own «clear all data» (`user-request`; NFR-12 / ACC-07).
 * Every step is idempotent: a second pass over an erased space finds nothing. A legal hold is checked again before
 * every step (NFR-12@accounts FR 6); the last one, the key, is also kept by the database itself.
 */
export async function eraseSpaceData(
  deps: ErasureDeps,
  householdId: string,
  reason: SpaceStepReason = "erasure-request",
): Promise<void> {
  const step = async (name: Parameters<ErasureDeps["platformAudit"]["spaceStep"]>[1], why = reason) => {
    if (await deps.spaces.held(householdId)) throw new ErasureError("LEGAL_HOLD");
    await deps.platformAudit.spaceStep(householdId, name, why);
  };
  // Each deletion is recorded in the platform log first: a run that stops part-way still shows what went.
  // Bulk actions (DAT-03): the values before and after of the records they changed, before those records go.
  await step("bulk-actions.records");
  await deps.bulkActions.eraseHousehold(householdId);
  // Transactions (FIN-03), accounts and liabilities (FIN-01), then the journal they posted to.
  await step("transactions.records");
  await deps.transactions.eraseHousehold(householdId);
  // Confirmed refund pairs (IMP-03): they name transactions by id only; the module publishes and consumes no events.
  await step("transfer-matching.records");
  await deps.transferMatching.eraseHousehold(householdId);
  // The category tree (BUD-01): after the transactions that will refer to it.
  await step("categories.records");
  await deps.categories.eraseHousehold(householdId);
  // The categories of the transactions (BUD-01 b): after module categories, whose outbox («categories.merged») feeds
  // the categorization queue — a publisher before its consumer, so a worker pass between the steps hands no event
  // into a queue already erased.
  await step("categorization.records");
  await deps.categorization.eraseHousehold(householdId);
  // The merchants (BUD-14 a): born from the transactions' descriptions, which went above; the module publishes and
  // consumes no events, so its place among the consumers is free — after categorization.
  await step("merchants.records");
  await deps.merchants.eraseHousehold(householdId);
  // Regular payments (BUD-07): after module categories, whose outbox («categories.merged») feeds the recurring queue —
  // a publisher before its consumer. They name merchants, categories, accounts and transactions by id only.
  await step("recurring.records");
  await deps.recurring.eraseHousehold(householdId);
  await step("accounts.records");
  await deps.accounts.eraseHousehold(householdId);
  await step("liabilities.records");
  await deps.liabilities.eraseHousehold(householdId);
  await step("ledger.journal");
  await deps.ledger.eraseHousehold(householdId);
  // Goals (BUD-05): after the journal, whose outbox («ledger.entry-recorded») feeds the goals queue (AC5) — a
  // publisher before its consumer, so a worker pass between the steps hands no event into a queue already erased.
  // They name accounts and transactions by id only.
  await step("goals.records");
  await deps.goals.eraseHousehold(householdId);
  // Snapshots of summaries (ARC-10@accounts FR 2): after the journal, whose outbox («ledger.entry-recorded») feeds the
  // reports queue — a publisher before its consumer. The states hold the computed values; a recomputation that reads the
  // erased journal finds its row gone and brings nothing back.
  await step("reports.records");
  await deps.reports.eraseHousehold(householdId);
  // The budget (BUD-02): it publishes and consumes no events; it names categories and accounts by id only. Its
  // worker writes only audit entries (swept with the log below), so it needs no second pass.
  await step("budget.records");
  await deps.budget.eraseHousehold(householdId);
  // Debt payoff plans (BUD-19): they name the accounts by id only; the module publishes and consumes no events.
  await step("debt-payoff.records");
  await deps.debtPayoff.eraseHousehold(householdId);
  // Saved views and list columns (DAT-01@accounts FR 7, FR 9): the users' own names and states of the lists; the module
  // publishes and consumes no events and has no queue.
  await step("saved-views.records");
  await deps.savedViews.eraseHousehold(householdId);
  // Parsing recipes (IMP-06): with their sealed account values, before the key goes; the module publishes and consumes
  // no events, and its worker writes only audit entries (swept with the log below).
  await step("import-recipes.records");
  await deps.importRecipes.eraseHousehold(householdId);
  // Import batches (IMP-01, IMP-16 FR 7): the sealed parses and the rows skipped as duplicates, before the key goes. They
  // name transactions and accounts by id only; the module publishes no events, and its worker writes only audit
  // entries (swept with the log below) and, after a rollback, rows into transactions — erased above, so a restore job
  // of an erased space finds nothing and the job rows go here.
  await step("import-sessions.records");
  await deps.importSessions.eraseHousehold(householdId);
  // Stored files (ARC-06 FR 4; #505 item 2): every object under the space's prefix (orphans too) and every row, after
  // the batches that name them and before the key goes. A failing object store throws here, so the run stops before
  // the key step and a second run repeats it. The module publishes and consumes no events and has no queue.
  await step("file-storage.files");
  await deps.fileStorage.eraseHousehold(householdId);
  await step("audit.log");
  await deps.audit.eraseHousehold(householdId);
  // Last: the key, with the space's record, in one locked transaction.
  await deps.spaces.eraseSpace(householdId);
  // The daily key task may have written into the space's log between the two steps above (a rewrap or a
  // provisioning records itself there). With the record gone nothing new arrives; sweep what did.
  // The same for the consumers of the queues (#296 item 11, #306 item 4): a worker pass that read its job before the
  // erasure of its module may write after it — sweep them once more, then the log, which their late writes reach.
  await step("categorization.records", "erasure-sweep");
  await deps.categorization.eraseHousehold(householdId);
  await step("goals.records", "erasure-sweep");
  await deps.goals.eraseHousehold(householdId);
  await step("reports.records", "erasure-sweep");
  await deps.reports.eraseHousehold(householdId);
  await step("recurring.records", "erasure-sweep");
  await deps.recurring.eraseHousehold(householdId);
  await step("audit.log", "erasure-sweep");
  await deps.audit.eraseHousehold(householdId);
}

async function eraseTargets(deps: ErasureDeps, request: RequestState): Promise<void> {
  // The account first: its sessions end with it, so the person writes nothing into a space being erased. A request of
  // scope `space` keeps the account (and its sessions): it erases the recorded spaces only.
  if (request.scope === "account") await deps.identity.eraseAccount(request.accountId);
  const reason = request.scope === "space" ? "user-request" : "erasure-request";
  for (const householdId of request.householdIds) await eraseSpaceData(deps, householdId, reason);
}

/** Refuses the whole run while a hold or another member stands; marks the spaces so that no member joins them. */
async function passGate(deps: ErasureDeps, accountId: string, only: readonly string[]): Promise<void> {
  const gate = await deps.spaces.gate({ accountId, ownedOnly: false, only, mode: "run" });
  if (gate.kind === "held") throw new ErasureError("LEGAL_HOLD");
  if (gate.kind === "shared") throw new ErasureError("SPACE_SHARED");
}

/** Runs a recorded request; the completion goes to the log only once everything is erased. */
export async function runErasure(deps: ErasureDeps, requestId: string): Promise<RequestState> {
  const request = requestStates(await deps.log.records(), deps.now()).find((r) => r.requestId === requestId);
  if (!request) throw new ErasureError("REQUEST_NOT_FOUND");
  // A space the account got after the request (a first sign-in within the 30 days) is erased too, and recorded so
  // that a re-application after a restore erases it as well.
  // A request of scope `space` names its space for good: the fresh space made after it is never part of it.
  const current = request.scope === "space" ? [] : await deps.spaces.spacesOf(request.accountId);
  const householdIds = [...new Set([...request.householdIds, ...current.map((s) => s.householdId)])];
  // Every space is checked before the account goes: one held or shared space erases nothing.
  await passGate(deps, request.accountId, householdIds);
  await eraseTargets(deps, { ...request, householdIds });
  const record: ErasureRecord = {
    kind: "completed",
    requestId,
    accountId: request.accountId,
    householdIds,
    at: new Date(deps.now()).toISOString(),
    scope: request.scope,
  };
  await deps.log.append(record);
  await deps.platformAudit.requestCompleted(requestId, "run");
  return requestStates([...(await deps.log.records())], deps.now()).find((r) => r.requestId === requestId)!;
}

/**
 * NFR-16 FR 9: after a restore from a copy, every completed erasure is applied again (the copy may predate it).
 * Pending requests stay pending: they still need the owner's run. A request under a legal hold is skipped, not failed
 * (the platform log says so), and applied by a later run after the lift. Returns the number of requests applied again.
 */
export async function reapplyErasures(deps: ErasureDeps): Promise<number> {
  let applied = 0;
  for (const request of requestStates(await deps.log.records(), deps.now())) {
    if (request.state !== "completed") continue;
    const { accountId, householdIds } = request;
    const gate = await deps.spaces.gate({ accountId, ownedOnly: false, only: householdIds, mode: "run" });
    if (gate.kind === "held") {
      await deps.platformAudit.requestCompleted(request.requestId, "held");
      continue;
    }
    await eraseTargets(deps, request);
    await deps.platformAudit.requestCompleted(request.requestId, "reapply");
    applied += 1;
  }
  return applied;
}

/** Every request with its state and deadline (the 30-day tracking of NFR-12 FR 3). */
export async function erasureStatus(deps: Pick<ErasureDeps, "log" | "now">): Promise<RequestState[]> {
  return requestStates(await deps.log.records(), deps.now());
}

/**
 * «Clear all data, keep the account» (NFR-12 / ACC-07; owner decision 2026-12-05; ACC-08@accounts FR 10): records one
 * request of scope `space` for every space the account owns, with the 30-day deadline of every request. A space the
 * account is only a member of is never part of it. An own space shared with another member, or a legal hold on the
 * account or on any own space, refuses the whole (nothing recorded). A pending request that covers every own space is
 * returned again. An account that owns no space: `SPACE_NOT_FOUND`.
 */
export async function requestClearData(
  deps: Pick<ErasureDeps, "log" | "newId" | "now"> & {
    readonly spaces: Pick<ErasureDeps["spaces"], "gate" | "release">;
    readonly platformAudit: Pick<ErasureDeps["platformAudit"], "requestRecorded">;
  },
  input: { readonly accountId: string },
): Promise<RequestState> {
  const { accountId } = input;
  const gate = await deps.spaces.gate({ accountId, ownedOnly: true, mode: "request" });
  if (gate.kind === "held") throw new ErasureError("LEGAL_HOLD");
  if (gate.kind === "shared") throw new ErasureError("SPACE_SHARED");
  const now = deps.now();
  const pending = (await clearRequests({ log: deps.log, now: () => now }, accountId)).filter(
    (r) => r.state === "pending",
  );
  const open = pending.findLast((r) => gate.householdIds.every((id) => r.householdIds.includes(id)));
  if (open) return open;
  if (gate.householdIds.length === 0) throw new ErasureError("SPACE_NOT_FOUND");
  const record: ErasureRecord = {
    kind: "requested",
    requestId: deps.newId(),
    accountId,
    householdIds: gate.householdIds,
    at: new Date(now).toISOString(),
    dueAt: new Date(erasureDueAt(now)).toISOString(),
    scope: "space",
  };
  try {
    await deps.log.append(record);
  } catch (error) {
    // Not recorded, so nothing will run: the spaces must not stay marked (no new space, writes refused).
    if (pending.length === 0) await deps.spaces.release(accountId);
    throw error;
  }
  await deps.platformAudit.requestRecorded(record.requestId, record.dueAt);
  return requestStates([record], now)[0]!;
}

/**
 * Runs a request of scope `space`: erases its spaces and only then records the completion — so a run that stopped
 * between is repeated whole by the queue's retry (every step is idempotent) and a pending request means «still
 * running». The account and its sessions are not touched and it is given no space here: the next sign-in or return
 * makes one by the first-sign-in rule (ACC-07 FR 2).
 */
export async function runClearData(deps: ErasureDeps, requestId: string): Promise<RequestState> {
  const request = requestStates(await deps.log.records(), deps.now()).find((r) => r.requestId === requestId);
  if (!request) throw new ErasureError("REQUEST_NOT_FOUND");
  if (request.scope !== "space") throw new ErasureError("NOT_CLEAR_DATA");
  if (request.state === "completed") return request;
  // At run time: a member who joined or a hold placed while the request waited in the queue keeps every space (nothing
  // erased). A space already erased by an earlier attempt is no longer the account's and is not counted.
  await passGate(deps, request.accountId, request.householdIds);
  await eraseTargets(deps, request);
  // The session lives on and the membership goes only at the key step, so a write made during the run may land in a
  // module already erased. With the membership gone no new write reaches the space: one more pass erases what did.
  for (const householdId of request.householdIds) await eraseSpaceData(deps, householdId, "erasure-sweep");
  await deps.log.append({
    kind: "completed",
    requestId,
    accountId: request.accountId,
    householdIds: request.householdIds,
    at: new Date(deps.now()).toISOString(),
    scope: "space",
  });
  await deps.platformAudit.requestCompleted(requestId, "run");
  return requestStates([...(await deps.log.records())], deps.now()).find((r) => r.requestId === requestId)!;
}
/** The spaces of requests of scope `space` still pending: the worker visits them though their record is going away. */
export async function pendingClearSpaces(deps: Pick<ErasureDeps, "log" | "now">): Promise<string[]> {
  return [
    ...new Set(
      requestStates(await deps.log.records(), deps.now())
        .filter((r) => r.scope === "space" && r.state === "pending")
        .flatMap((r) => [...r.householdIds]),
    ),
  ];
}

export type ClearDataState =
  | { readonly state: "idle"; readonly failed: false }
  | {
      readonly state: "running";
      readonly failed: boolean;
      readonly requestId: string;
      readonly requestedAt: string;
      /** Set with `failed: true`: when the run died. */
      readonly failedAt?: string;
    }
  | {
      readonly state: "completed";
      readonly failed: false;
      readonly requestId: string;
      readonly completedAt: string;
    };

/** The account's «clear all data» requests, oldest first (log alone). */
export async function clearRequests(
  deps: Pick<ErasureDeps, "log" | "now">,
  accountId: string,
): Promise<RequestState[]> {
  return requestStates(await deps.log.records(), deps.now()).filter(
    (r) => r.scope === "space" && r.accountId === accountId,
  );
}

/**
 * The account's whole «clear all data»: nothing, running or done. Every request not finished counts: it is running while
 * any is pending, and `failed` while any of those is dead — a newer one never hides an older dead one. `failedAt` tells
 * from the queue whether the run of a pending request is dead (retries exhausted; ISO time) or still queued or running
 * (null).
 */
export async function clearDataStatus(
  deps: Pick<ErasureDeps, "log" | "now">,
  accountId: string,
  failedAt: (request: RequestState) => Promise<string | null> = async () => null,
): Promise<ClearDataState> {
  const all = await clearRequests(deps, accountId);
  const latest = all.at(-1);
  if (!latest) return { state: "idle", failed: false };
  const pending = all.filter((r) => r.state === "pending").reverse();
  if (pending.length === 0)
    return {
      state: "completed",
      failed: false,
      requestId: latest.requestId,
      completedAt: latest.completedAt!,
    };
  for (const request of pending) {
    const at = await failedAt(request);
    if (at !== null)
      return {
        state: "running",
        failed: true,
        requestId: request.requestId,
        requestedAt: request.requestedAt,
        failedAt: at,
      };
  }
  const newest = pending[0]!;
  return { state: "running", failed: false, requestId: newest.requestId, requestedAt: newest.requestedAt };
}

/**
 * Puts the dead runs of the account's pending «clear all data» requests back in the queue (ACC-07 UI). Only the spaces
 * they already hold; `requeue` returns how many dead runs went back. None → refused (`NOTHING_TO_RETRY`), nothing
 * recorded. Each retry is logged (ids and time, no data). It needs no new step-up: it only finishes a deletion that was
 * already confirmed.
 */
export async function retryClearData(
  deps: Pick<ErasureDeps, "log" | "now">,
  accountId: string,
  requeue: (request: RequestState) => Promise<number>,
): Promise<void> {
  let retried = 0;
  for (const request of await clearRequests(deps, accountId)) {
    if (request.state !== "pending" || (await requeue(request)) === 0) continue;
    retried += 1;
    await deps.log.append({
      kind: "retried",
      requestId: request.requestId,
      accountId,
      householdIds: request.householdIds,
      at: new Date(deps.now()).toISOString(),
      scope: "space",
    });
  }
  if (retried === 0) throw new ErasureError("NOTHING_TO_RETRY");
}
