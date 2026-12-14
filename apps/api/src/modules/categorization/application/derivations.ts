import {
  DERIVATION_FOREGROUND_MAX,
  derivationStalled,
  deriveSuggestions,
  historyCheck,
  historySplitCheck,
  rowMerchants,
  type HistoryCheck,
  type DerivationRow,
  type DerivedSuggestion,
} from "../domain/index.ts";
import type { AuditHandOff } from "./rules.ts";

/**
 * The derivation of category rules from a history file (BUD-21@PoC FR 9–15, FR 17, FR 26; wave 2 row 235). The rows
 * come from module import-sessions (the confirmed batch, its labels resolved to the space's categories, BUD-21 b);
 * the merchant of each row is the one module merchants' cleaning gives its text (FR 9) — read only, no merchant is
 * born. The engine (domain/history-derivation.ts) runs over the whole array: up to 2 000 rows in the request, more in
 * the background with «оброблено X з N рядків» (FR 10). A second start while one runs starts nothing (EC10).
 */

/** A categorised row of a confirmed history batch, as module import-sessions gives it (`HistoryRowsSource`). */
export interface HistorySourceRow {
  readonly row: number;
  readonly date: string;
  readonly amount: string;
  readonly currency: string | null;
  readonly counterparty: string | null;
  readonly description: string | null;
  /** The description as the user may see it: an IBAN or a card number masked to its last 4 characters. */
  readonly shown: string | null;
  readonly accountId: string | null;
  /** The space's category of the row's label; null — a transfer. */
  readonly categoryId: string | null;
  /** FR 16 (row 236): a transfer row of the file (its mark, or a label marked as a transfer). */
  readonly transfer: boolean;
  readonly tags: readonly string[];
  /** BUD-21 FR 32: the row's MCC when the file has such a column; an extra check of the suggestions only. */
  readonly mcc?: string | null;
  /**
   * BUD-21 FR 9: the row's text columns in the order the merchant is looked for (counterparty, description, the other
   * text columns left to right); absent — the counterparty and the description are all.
   */
  readonly texts?: readonly string[];
}

/** Module import-sessions' history batches, bound by the caller to nothing: every call names the space. */
export interface HistoryRowsSource {
  /** The categorised rows of a confirmed history batch of the space; null — no such batch, not confirmed, or gone. */
  rows(householdId: string, batchId: string): Promise<readonly HistorySourceRow[] | null>;
  /** Which of `batchIds` are history batches the space still stores. */
  existing(householdId: string, batchIds: readonly string[]): Promise<ReadonlySet<string>>;
}

/** FR 9: module merchants' names of texts, read only (`MerchantDirectory.knownMerchants`). */
export interface DerivationMerchants {
  knownNames(householdId: string, texts: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export type DerivationStatus = "running" | "completed" | "failed";

export interface DerivationRun {
  readonly id: string;
  readonly batchId: string;
  readonly actorAccountId: string;
  readonly status: DerivationStatus;
  readonly count: number;
  readonly processed: number;
  readonly createdAt: number;
  readonly endedAt: number | null;
  /** FR 30: when «оброблено X» last changed; absent or null — not since `createdAt`. */
  readonly progressAt?: number | null;
  /** FR 18 (row 237): the check on the history of a completed run; null — running, failed or derived before it. */
  readonly check?: HistoryCheck | null;
}

export interface StoredSuggestion extends DerivedSuggestion {
  readonly ordinal: number;
}

/** The derivations part of the categorization schema, in one transaction of the module (adapters/db/derivations.ts). */
export interface DerivationsTx {
  /** Holds the batch's derivations to the end of the transaction: one start at a time. */
  lockBatch(householdId: string, batchId: string): Promise<void>;
  running(householdId: string, batchId: string): Promise<DerivationRun | null>;
  latest(householdId: string, batchId: string): Promise<DerivationRun | null>;
  run(householdId: string, id: string, lock?: boolean): Promise<DerivationRun | null>;
  /** Holds the space's starts to the end of the transaction, so the bound on running runs is not raced. */
  lockSpace(householdId: string): Promise<void>;
  /** How many runs of the space are running now. */
  runningCount(householdId: string): Promise<number>;
  /**
   * The retention of finished runs: all but the `keep` newest finished runs of the batch go with their suggestions;
   * returns how many went. A running run is never touched.
   */
  pruneFinished(householdId: string, batchId: string, keep: number): Promise<number>;
  insertRun(householdId: string, run: DerivationRun): Promise<void>;
  /** Queues the background run (`categorization.history-derivation`), one job per run. */
  enqueueRun(householdId: string, id: string): Promise<void>;
  enqueueAudit(householdId: string, handOff: AuditHandOff): Promise<void>;
  /** FR 10, FR 30: «оброблено X» of a running run; `at` — when it changed (kept only when X grew). */
  setProgress(householdId: string, id: string, processed: number, at: number): Promise<void>;
  finish(
    householdId: string,
    id: string,
    status: "completed" | "failed",
    suggestions: readonly DerivedSuggestion[],
    at: number,
    check?: HistoryCheck | null,
  ): Promise<void>;
  suggestions(householdId: string, derivationId: string): Promise<StoredSuggestion[]>;
  /** The batches the space has derivations of. */
  batches(householdId: string): Promise<string[]>;
  /** FR 24: the derivations of batches that are gone, with their suggestions; returns how many. */
  forget(householdId: string, batchIds: readonly string[]): Promise<number>;
  /** BUD-14 FR 16 (row 237): the latest derivation of each batch, newest first. */
  latestPerBatch(householdId: string): Promise<DerivationRun[]>;
  /** FR 23 (row 237): the rejected suggestions of the space, as `rejectionKey`s. */
  rejections(householdId: string): Promise<ReadonlySet<string>>;
  /** FR 23: rejects for good; false — rejected already. */
  reject(
    householdId: string,
    rejection: {
      readonly key: string;
      readonly categoryId: string;
      readonly actorAccountId: string;
      readonly at: number;
    },
  ): Promise<boolean>;
}

/** FR 23: a rejection is the suggestion's conditions (their canonical key) with its category. */
export const rejectionKey = (key: string, categoryId: string): string => `${categoryId} ${key}`;

export type DerivationsRun = <T>(householdId: string, work: (tx: DerivationsTx) => Promise<T>) => Promise<T>;

export interface DerivationDeps {
  readonly source: HistoryRowsSource;
  readonly merchants: DerivationMerchants;
  /**
   * FR 16 (row 236): the id of the space's service category «Переказ» (module categories' `serviceCategory`) — the
   * category of the transfer rows, so a suggestion of them has the action «категорія „Переказ“»; null — none.
   */
  readonly transferCategory: (householdId: string) => Promise<string | null>;
  readonly now: () => number;
  readonly newId: () => string;
  /**
   * The release flag of the derivation (CICD-06) as the worker asks it: off — the job derives nothing and the run ends
   * failed. Absent — not asked (the request's own run: its route already is behind the flag).
   */
  readonly enabled?: (householdId: string) => Promise<boolean>;
  /** FR 30: told of the internal error a run ended failed on (the adapters log its class only). */
  readonly failed?: (error: unknown) => void;
  /** BUD-21@main-flows FR 4: the share from which a candidate is «невпевнене»; absent — the PoC's 60 %. */
  readonly mixedFromPercent?: number;
}

/** The batch is not a confirmed history file of the space (or it is gone): nothing to derive from. */
export class DerivationSourceMissing extends Error {
  constructor() {
    super("History batch not found or not confirmed");
    this.name = "DerivationSourceMissing";
  }
}

/**
 * Lead decision (2026-11-30; the owner did not approve; #762 follow-up 1): no requirement gives a number for runs, so a
 * space has at most 3 runs running at once, and a file keeps its 3 latest finished runs (older ones, with their
 * suggestions, go when a new run starts).
 */
export const DERIVATIONS_RUNNING_MAX = 3;
export const DERIVATIONS_KEPT_PER_BATCH = 3;

/** The space already has `limit` runs running: a new one waits for one to end (422 LIMIT_REACHED). */
export class DerivationLimitReached extends Error {
  readonly limit = DERIVATIONS_RUNNING_MAX;
  constructor() {
    super("Too many history derivations running");
    this.name = "DerivationLimitReached";
  }
}

/** FR 26 «запуск виведення»: who and how many rows — never a value of the file. */
function startAudit(run: DerivationRun): AuditHandOff {
  return {
    key: `categorization.history-derivation:${run.id}`,
    actorAccountId: run.actorAccountId,
    entity: "categorization.history-derivation",
    entityId: run.id,
    action: "create",
    changes: [
      { field: "batchId", before: null, after: run.batchId, sensitive: false },
      { field: "count", before: null, after: String(run.count), sensitive: false },
      { field: "status", before: null, after: run.status, sensitive: false },
    ],
  };
}

/** FR 26, FR 30: a run that ended failed — its state, never a value of the file. */
function failedAudit(run: DerivationRun, actorAccountId: string | null): AuditHandOff {
  return {
    key: `categorization.history-derivation:${run.id}:failed`,
    actorAccountId,
    entity: "categorization.history-derivation",
    entityId: run.id,
    action: "update",
    changes: [{ field: "status", before: "running", after: "failed", sensitive: false }],
  };
}

/** FR 30: has the running run's progress stood still for 5 minutes at `now`? */
export const runStalled = (run: DerivationRun, now: number): boolean =>
  run.status === "running" && derivationStalled(run.progressAt ?? run.createdAt, now);

/**
 * FR 30: the run ends failed under its lock if it is still running (and, for a stall, still without progress) — no
 * suggestions are written, so nothing of it is half-created; with its audit entry. Returns the run as it is after.
 */
async function failRun(
  deps: Pick<DerivationDeps, "now">,
  tx: DerivationsTx,
  householdId: string,
  runId: string,
  reason: "error" | "stalled",
  actorAccountId: string | null,
): Promise<DerivationRun | null> {
  const locked = await tx.run(householdId, runId, true);
  if (!locked || locked.status !== "running") return locked;
  if (reason === "stalled" && !runStalled(locked, deps.now())) return locked;
  const at = deps.now();
  await tx.finish(householdId, runId, "failed", [], at);
  await tx.enqueueAudit(householdId, failedAudit(locked, actorAccountId));
  return { ...locked, status: "failed", endedAt: at };
}

/**
 * FR 30, AC46: a running run whose progress has not changed for 5 minutes ends failed when it is looked at, so the step
 * shows «Невдала» instead of the progress; a later end of its run changes nothing (EC17: it is no longer running).
 */
export async function failIfStalled(
  deps: Pick<DerivationDeps, "now">,
  inSpace: DerivationsRun,
  householdId: string,
  run: DerivationRun,
): Promise<DerivationRun> {
  if (!runStalled(run, deps.now())) return run;
  return (await inSpace(householdId, (tx) => failRun(deps, tx, householdId, run.id, "stalled", null))) ?? run;
}

/**
 * FR 10, EC10: starts the derivation of a confirmed history batch — or, while one runs for it, shows that one
 * (`started: false`). The run and its background job are one transaction; the job is the fallback of the request's
 * own run, so a run never stays «в обробці» for good (a dead job goes back with the daily recovery).
 */
export async function startDerivation(
  deps: DerivationDeps,
  inSpace: DerivationsRun,
  input: { readonly householdId: string; readonly actorAccountId: string; readonly batchId: string },
): Promise<{
  readonly run: DerivationRun;
  readonly started: boolean;
  readonly rows: readonly HistorySourceRow[] | null;
  readonly audit: AuditHandOff | null;
}> {
  const rows = await deps.source.rows(input.householdId, input.batchId);
  if (rows === null) throw new DerivationSourceMissing();
  return inSpace(input.householdId, async (tx) => {
    await tx.lockBatch(input.householdId, input.batchId);
    const running = await tx.running(input.householdId, input.batchId);
    // FR 30: a run without progress for 5 minutes is failed, so it does not hold the start of a new one.
    const stalled =
      running && runStalled(running, deps.now())
        ? await failRun(deps, tx, input.householdId, running.id, "stalled", null)
        : running;
    if (stalled?.status === "running") return { run: stalled, started: false, rows: null, audit: null };
    await tx.lockSpace(input.householdId);
    if ((await tx.runningCount(input.householdId)) >= DERIVATIONS_RUNNING_MAX)
      throw new DerivationLimitReached();
    // The new run is one of the kept ones: only the newest `KEPT - 1` finished runs stay beside it.
    await tx.pruneFinished(input.householdId, input.batchId, DERIVATIONS_KEPT_PER_BATCH - 1);
    const run: DerivationRun = {
      id: deps.newId(),
      batchId: input.batchId,
      actorAccountId: input.actorAccountId,
      status: "running",
      count: rows.length,
      processed: 0,
      createdAt: deps.now(),
      endedAt: null,
    };
    await tx.insertRun(input.householdId, run);
    await tx.enqueueRun(input.householdId, run.id);
    const audit = startAudit(run);
    await tx.enqueueAudit(input.householdId, audit);
    return { run, started: true, rows, audit };
  });
}

/**
 * FR 16 (row 236): the transfer rows take the category «Переказ» (`transferId`), so the engine derives their
 * suggestions in the same way and with the same thresholds as any other category — over the same array, so a
 * merchant's rows that are partly transfers are as mixed as with any two categories. Without «Переказ» (never in a
 * space whose tree is written) the transfer rows are left out, as before row 236.
 */
export function withTransferCategory(
  rows: readonly HistorySourceRow[],
  transferId: string | null,
): (HistorySourceRow & { readonly categoryId: string })[] {
  return rows.flatMap((r) => {
    const categoryId = r.transfer ? transferId : r.categoryId;
    return categoryId === null ? [] : [{ ...r, categoryId }];
  });
}

/** FR 9: a row's text columns in the order the merchant is looked for; «» — an empty cell. */
export function textsOf(r: HistorySourceRow): readonly string[] {
  return r.texts ?? [r.counterparty ?? "", r.description ?? ""];
}

/** FR 9: the text «Опис містить» reads — the row's text columns together, the empty ones left out; null — none. */
export function descriptionOf(r: HistorySourceRow): string | null {
  const filled = textsOf(r)
    .map((t) => t.trim())
    .filter((t) => t !== "");
  return filled.length === 0 ? null : filled.join(" · ");
}

/** FR 10: the merchants are read this many texts at a time; the progress moves after each part. */
export const DERIVATION_PART_ROWS = 1000;

/**
 * FR 9: each text column's cleaned value (module merchants, read only), then the merchant over the whole array — a
 * «загальна фраза банку» is known only once every row is read. `progress` is told after each part of
 * `DERIVATION_PART_ROWS` rows how many are done.
 */
export async function merchantsOfRows(
  merchants: DerivationMerchants,
  householdId: string,
  source: readonly HistorySourceRow[],
  progress?: (done: number) => Promise<void>,
): Promise<(string | null)[]> {
  return rowMerchants(await cleanedTextsOf(merchants, householdId, source, progress));
}

/** FR 9: each row's cleaned text columns (module merchants, read only), `DERIVATION_PART_ROWS` rows at a time. */
export async function cleanedTextsOf(
  merchants: DerivationMerchants,
  householdId: string,
  source: readonly HistorySourceRow[],
  progress?: (done: number) => Promise<void>,
): Promise<(string | null)[][]> {
  const cleaned: (string | null)[][] = [];
  for (let at = 0; at < source.length; at += DERIVATION_PART_ROWS) {
    const part = source.slice(at, at + DERIVATION_PART_ROWS);
    const names = await merchants.knownNames(
      householdId,
      part.flatMap((r) => textsOf(r).filter((t) => t !== "")),
    );
    for (const r of part) cleaned.push(textsOf(r).map((t) => (t === "" ? null : (names.get(t) ?? null))));
    await progress?.(cleaned.length);
  }
  return cleaned;
}

/**
 * FR 30, AC38: a run of the derivation (`deriveRun`) that an internal error stopped ends failed at once — no suggestions
 * are written, and «Повторити» starts a new run. Only when even that cannot be written does the error go on (the job is
 * retried, a dead one goes back with the daily recovery).
 */
export async function executeDerivation(
  deps: DerivationDeps,
  inSpace: DerivationsRun,
  householdId: string,
  runId: string,
  rows?: readonly HistorySourceRow[] | null,
): Promise<void> {
  try {
    await deriveRun(deps, inSpace, householdId, runId, rows);
  } catch (error) {
    const failed = await inSpace(householdId, (tx) =>
      failRun(deps, tx, householdId, runId, "error", null),
    ).catch(() => null);
    if (failed?.status !== "failed") throw error;
    deps.failed?.(error);
  }
}

/**
 * The job found the release flag off: nothing is derived and the run ends failed (no suggestions), so it neither hangs
 * «в обробці» nor derives for a space whose feature was switched off; the job itself is done.
 */
export async function derivationJob(
  deps: DerivationDeps,
  inSpace: DerivationsRun,
  householdId: string,
  runId: string,
): Promise<void> {
  if (deps.enabled && !(await deps.enabled(householdId))) {
    await inSpace(householdId, (tx) => failRun(deps, tx, householdId, runId, "error", null));
    return;
  }
  await executeDerivation(deps, inSpace, householdId, runId);
}

/**
 * FR 9–15, FR 17: a run of the derivation — the rows (`rows`, or read again from the batch), each row's merchant from
 * module merchants' cleaning of its text columns (`rowMerchants`; read only: FR 9, no merchant is born), the
 * engine, then the suggestions written and the run completed under the run's lock. It can run twice (the request and
 * the job): the second finds the run no longer running and writes nothing; the result is the same (FR 11).
 */
async function deriveRun(
  deps: DerivationDeps,
  inSpace: DerivationsRun,
  householdId: string,
  runId: string,
  rows?: readonly HistorySourceRow[] | null,
): Promise<void> {
  const run = await inSpace(householdId, (tx) => tx.run(householdId, runId));
  if (!run || run.status !== "running") return;
  const read = rows ?? (await deps.source.rows(householdId, run.batchId));
  if (read === null) {
    await inSpace(householdId, async (tx) => {
      const locked = await tx.run(householdId, runId, true);
      if (locked?.status === "running") await tx.finish(householdId, runId, "failed", [], deps.now());
    });
    return;
  }
  const transferId = read.some((r) => r.transfer) ? await deps.transferCategory(householdId) : null;
  const source = withTransferCategory(read, transferId);
  const background = read.length > DERIVATION_FOREGROUND_MAX;
  // FR 9: each text column's cleaned value (module merchants, read only), then the merchant over the whole file — a
  // «загальна фраза банку» is known only once every row is read.
  const merchants = await merchantsOfRows(deps.merchants, householdId, source, (done) =>
    background
      ? // «оброблено X з N»: all N only once the suggestions are written.
        inSpace(householdId, (tx) =>
          tx.setProgress(householdId, runId, Math.min(done, source.length - 1), deps.now()),
        )
      : Promise.resolve(),
  );
  const prepared: DerivationRow[] = source.map((r, i) => ({
    row: r.row,
    date: r.date,
    amount: r.amount,
    currency: r.currency,
    merchant: merchants[i]!,
    // FR 9: «Опис» is every text column of the row together.
    description: descriptionOf(r),
    accountId: r.accountId,
    categoryId: r.categoryId,
    tags: r.tags,
    mcc: r.mcc ?? null,
  }));
  const suggestions = deriveSuggestions(prepared, transferId, deps.mixedFromPercent);
  // FR 18 (row 237): the check on the history — the suggestions above are from the whole array all the same.
  // BUD-21@main-flows FR 6: the 80/20 check rides with the rolling one (the PoC screen reads the rolling one).
  const check = { ...historyCheck(prepared, transferId), split: historySplitCheck(prepared, transferId) };
  await inSpace(householdId, async (tx) => {
    const locked = await tx.run(householdId, runId, true);
    if (locked?.status !== "running") return;
    await tx.finish(householdId, runId, "completed", suggestions, deps.now(), check);
  });
}

/** FR 24: the daily sweep — the derivations of batches no longer stored go with their suggestions. */
export async function forgetGoneBatches(
  deps: Pick<DerivationDeps, "source">,
  inSpace: DerivationsRun,
  householdId: string,
): Promise<number> {
  const batches = await inSpace(householdId, (tx) => tx.batches(householdId));
  if (batches.length === 0) return 0;
  const kept = await deps.source.existing(householdId, batches);
  const gone = batches.filter((b) => !kept.has(b));
  return gone.length === 0 ? 0 : inSpace(householdId, (tx) => tx.forget(householdId, gone));
}
