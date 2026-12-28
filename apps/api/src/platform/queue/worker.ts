import { randomUUID } from "node:crypto";
import type { EventRef } from "../events/define.ts";
import { runJob } from "../telemetry/jobs.ts";
import { logEvent } from "../telemetry/signals.ts";
import {
  DEFAULT_LEASE_MS,
  DEFER_DELAY_MS,
  JobDeferred,
  MAX_ATTEMPTS,
  retryDelayMs,
  type JobContext,
  type JobDefinition,
  type JobHandler,
} from "./define.ts";
import type { NewJob } from "./outbox.ts";
import { LeaseLostError, type ClaimedJob, type JobStore } from "./store.ts";
import type { Wakeups } from "./wakeups.ts";

/**
 * The worker role's loop (ARC-04, ARC-02 FR 1–2). The worker keeps no state of its own between jobs: every job,
 * event, attempt and lease is in the database, so any worker instance can be stopped, killed or added. Each pass:
 * for every module queue and every space, (1) hand the module's new events to the job queues of their consumers
 * and mark them dispatched — a crash in between hands them over again, and the consumer's job key (the event id)
 * keeps that a single job; (2) take due jobs up to the free capacity, heavy jobs only up to the one shared limit
 * across all spaces and modules and up to the limit of one space (ARC-04@accounts FR 5), and run each in its module's
 * household transaction. Spaces take turns as modules do: a pass starts with the space after the one that last
 * started a job, so a space with a backlog never keeps the others waiting for a free slot (FR 5, fair distribution).
 *
 * With `wakeups` and stores that answer `pendingWork`, no pass visits every space: once in `sweepMs` a sweep beside the
 * passes only asks which spaces have work and names them to the next passes, which do all the taking and handing over.
 */
export interface WorkerQueue {
  readonly store: JobStore;
  readonly handlers: readonly JobHandler[];
}

/** A module's consumer of an event: each event becomes one job of `job` in the consumer's queue. */
export interface EventSubscription {
  readonly event: EventRef;
  readonly consumer: string;
  readonly job: JobDefinition;
}

export interface WorkerOptions {
  readonly queues: readonly WorkerQueue[];
  readonly subscriptions?: readonly EventSubscription[];
  /** The spaces whose queues the worker serves (the household module's list in main.ts). */
  readonly households: () => Promise<readonly string[]>;
  /** The module's kill switch (CICD-06, ADR-0004): no job of a killed module is taken. */
  readonly moduleAvailable?: (module: string) => Promise<boolean>;
  /** Jobs at a time in this worker (default 4). */
  readonly concurrency?: number;
  /** Heavy jobs at a time in this worker, across all spaces (default 2, at most `concurrency`; FR 5). */
  readonly heavyLimit?: number;
  /**
   * ARC-04@accounts FR 5: heavy jobs (an import, OCR) of one space at a time, across its modules in this worker and
   * across the worker instances in one module's queue (default 1, at most `heavyLimit`). With it below `heavyLimit`, a
   * space's long import never takes the slot another space's import needs.
   */
  readonly heavyPerSpace?: number;
  /** Pause between passes when there was nothing to do (default 1 s). */
  readonly pollMs?: number;
  /** Delay before the next attempt (default `retryDelayMs`; tests pass 0). */
  readonly retryDelayMs?: (failedAttempt: number) => number;
  /** Delay before a deferred job (JobDeferred) runs again (default: the job's own, else DEFER_DELAY_MS; tests pass 0). */
  readonly deferDelayMs?: number;
  /** Events taken from one outbox in one pass (default 100). */
  readonly dispatchBatch?: number;
  /**
   * Which spaces have new work (wakeups.ts). With it a pass serves the spaces that were woken, that had work in the
   * last pass or were left waiting for a free slot; all spaces are looked at only once in `sweepMs`: that costs queries
   * in proportion to modules × spaces, which an idle space does not need on every second. If every store has
   * `pendingWork`, the look is a read-only sweep beside the passes (one query at a time), so it never holds a busy space
   * back; otherwise it is a pass that serves every space. Without `wakeups` every pass serves every space.
   */
  readonly wakeups?: Wakeups;
  /**
   * With `wakeups`: how often all spaces are looked at, from one start to the next (default 10 s). A space with no
   * wake-up waits at most this long and the sweep itself; a sweep longer than this is followed by the next at once.
   */
  readonly sweepMs?: number;
  /**
   * ARC-04@PoC FR 5, aging (#1269): the longest time the background tier may stay without a slot while it asks for
   * one (default 30 s). After it the next pass offers the background tier one job before the foreground tier, so a
   * steady inflow of foreground jobs cannot keep a background job waiting indefinitely; one job per interval, so the
   * foreground is not starved either.
   */
  readonly backgroundMaxWaitMs?: number;
  /** The clock in milliseconds (default `Date.now`; tests pass a fake one). */
  readonly now?: () => number;
}

export interface Worker {
  /** This instance's id in the leases of the jobs it holds. */
  readonly owner: string;
  /** One pass; resolves once the jobs it took have started. Returns how many events and jobs it handled. */
  tick(): Promise<number>;
  /** Resolves when every job this worker has started has ended. */
  idle(): Promise<void>;
  /** Starts the timer loop. */
  start(): void;
  /** No more passes; running jobs are told to stop and, if they give up, go back to the queue unchanged. */
  stop(): Promise<void>;
  /** How many jobs (and heavy jobs) run now. */
  readonly running: { readonly all: number; readonly heavy: number };
}

export const DEFAULT_CONCURRENCY = 4;
export const DEFAULT_HEAVY_LIMIT = 2;
export const DEFAULT_HEAVY_PER_SPACE = 1;
export const DEFAULT_POLL_MS = 1_000;
export const DEFAULT_SWEEP_MS = 10_000;
export const DEFAULT_BACKGROUND_MAX_WAIT_MS = 30_000;

/** The batch is not to be done as one: rolled back, the claimed job runs alone. */
class BatchRefused extends Error {}

function errorClass(error: unknown): string {
  const name = error instanceof Error ? error.constructor.name || error.name : typeof error;
  return /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name) ? name : "Error";
}

export function createWorker(options: WorkerOptions): Worker {
  const owner = randomUUID();
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const heavyLimit = options.heavyLimit ?? Math.min(DEFAULT_HEAVY_LIMIT, concurrency);
  const heavyPerSpace = options.heavyPerSpace ?? Math.min(DEFAULT_HEAVY_PER_SPACE, heavyLimit);
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const delay = options.retryDelayMs ?? retryDelayMs;
  const batch = options.dispatchBatch ?? 100;
  const sweepMs = options.sweepMs ?? DEFAULT_SWEEP_MS;
  const subscriptions = options.subscriptions ?? [];
  const backgroundMaxWaitMs = options.backgroundMaxWaitMs ?? DEFAULT_BACKGROUND_MAX_WAIT_MS;
  const clock = options.now ?? Date.now;
  if (!(backgroundMaxWaitMs >= 0)) throw new Error("backgroundMaxWaitMs must not be negative");
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("concurrency must be at least 1");
  if (!Number.isInteger(heavyLimit) || heavyLimit < 1 || heavyLimit > concurrency)
    throw new Error("heavyLimit must be between 1 and concurrency");
  if (!Number.isInteger(heavyPerSpace) || heavyPerSpace < 1 || heavyPerSpace > heavyLimit)
    throw new Error("heavyPerSpace must be between 1 and heavyLimit");

  const byModule = new Map<string, { store: JobStore; handlers: Map<string, JobHandler> }>();
  for (const queue of options.queues) {
    if (byModule.has(queue.store.module)) throw new Error(`Queue of ${queue.store.module} is given twice`);
    const handlers = new Map<string, JobHandler>();
    for (const handler of queue.handlers) {
      if (!handler.job.name.startsWith(`${queue.store.module}.`))
        throw new Error(`Module ${queue.store.module} may run only jobs named «${queue.store.module}.…»`);
      handlers.set(handler.job.name, handler);
    }
    byModule.set(queue.store.module, { store: queue.store, handlers });
  }
  for (const s of subscriptions) {
    const consumer = byModule.get(s.consumer);
    if (!consumer?.handlers.has(s.job.name))
      throw new Error(
        `${s.consumer} consumes ${s.event.name}@v${s.event.version} with ${s.job.name}, which it does not run`,
      );
  }

  const abort = new AbortController();
  const inFlight = new Set<Promise<void>>();
  let all = 0;
  let heavy = 0;
  // FR 5: the heavy jobs this worker runs now, by space (every module); a space at its limit takes no more.
  const heavyBySpace = new Map<string, number>();
  let stopped = false;
  // FR 5: the space that last started a job in a tier; the next pass starts with the space after it (in the order of
  // ids). One per tier (#1269): a foreground job of the space "h9" must not move the turn of the background backlog.
  const lastSpace: [string | undefined, string | undefined] = [undefined, undefined];
  // Aging (#1269): since when the background tier asked for a slot and found none; cleared when it starts a job.
  let backgroundBlockedSince: number | undefined;
  // The background jobs the aged turn at the head of a pass may still start (one).
  let agedLeft = 0;
  // The module a pass starts with, per tier: the one after the module that last started a job there (#1158).
  const nextModule = [0, 0];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: Promise<number> | undefined;
  // With `wakeups`: the spaces to serve in the next light pass, and when the last pass over all spaces began.
  const wanted = new Set<string>();
  let sweepAll = true;
  let lastSweep = Number.NEGATIVE_INFINITY;
  // How many wake-ups have come: a reading of the spaces list sees whether one arrived while it ran.
  let wakeUps = 0;
  // The spaces that found no free slot in their last step, with the modules that waited: a job that ends wakes the
  // worker for them, and the next pass asks only those modules (#1743: a pass over every module of a space costs
  // dozens of round trips, and one such pass per freed slot kept a backlog at ~4 jobs a second on a CI runner).
  const slotWaiting = new Map<string, Set<string>>();
  // The same, handed to the next pass (taken and cleared there).
  const slotWanted = new Map<string, Set<string>>();
  let waiting = false;
  let wakeNow: (() => void) | undefined;
  const scoutable =
    options.wakeups !== undefined && [...byModule.values()].every((m) => m.store.pendingWork !== undefined);
  // The sweep that runs beside the passes now (never two).
  let scouting: Promise<void> | undefined;
  const unsubscribe = options.wakeups?.subscribe((householdId) => {
    wakeUps += 1;
    if (householdId === null) sweepAll = true;
    else wanted.add(householdId);
    wakeNow?.();
  });

  async function dispatch(store: JobStore, householdId: string): Promise<number> {
    const events = await store.pendingEvents(householdId, batch);
    if (events.length === 0) return 0;
    // One insert for each consumer; a crash before markDispatched hands the events over again (the keys keep one job).
    const byConsumer = new Map<string, NewJob[]>();
    for (const event of events)
      for (const s of subscriptions) {
        if (s.event.name !== event.name || s.event.version !== event.version) continue;
        const jobs = byConsumer.get(s.consumer) ?? [];
        jobs.push({
          name: s.job.name,
          key: event.id,
          payload: event.payload,
          heavy: s.job.heavy === true,
          traceparent: event.traceparent,
        });
        byConsumer.set(s.consumer, jobs);
      }
    for (const [consumer, jobs] of byConsumer) {
      const target = byModule.get(consumer)!.store;
      if (target.enqueueMany) await target.enqueueMany(householdId, jobs);
      else for (const job of jobs) await target.enqueue(householdId, job);
    }
    await store.markDispatched(
      householdId,
      events.map((e) => e.id),
    );
    return events.length;
  }

  function context(handler: JobHandler, job: ClaimedJob): JobContext<unknown> {
    return {
      id: job.id,
      householdId: job.householdId,
      key: job.key,
      payload: handler.job.schema.parse(job.payload),
      attempt: job.attempt,
      signal: abort.signal,
    };
  }

  const carrier = (job: ClaimedJob) => (job.traceparent ? { traceparent: job.traceparent } : undefined);

  /**
   * NFR-04: the claimed job and the queued ones of its name in one transaction (`JobStore.completeMany`). False — the
   * batch was rolled back (or not run) and the claimed job is to run alone, so a failure is counted against one job
   * exactly as without batches. A lost lease and a stopping worker are thrown on to the caller.
   */
  async function completeBatch(store: JobStore, handler: JobHandler, job: ClaimedJob): Promise<boolean> {
    const size = handler.job.batch ?? 1;
    if (!store.completeMany || size < 2 || job.heavy || job.attempt !== 1) return false;
    let held = 0;
    try {
      await store.completeMany(job, owner, size, async (jobs, q) => {
        held = jobs.length;
        if (jobs.length === 1) return handler.run(context(handler, job), q);
        const contexts = jobs.map((j) => context(handler, j));
        if (handler.batchable && !(await handler.batchable(contexts, q))) throw new BatchRefused();
        if (handler.runMany) return handler.runMany(contexts, q);
        for (const [i, j] of jobs.entries()) {
          if (abort.signal.aborted) throw new BatchRefused();
          // The claimed job runs in the span around the batch; each other one in the trace of its own request.
          if (i === 0) await handler.run(contexts[i]!, q);
          else
            await runJob(j.name, carrier(j), () => handler.run(contexts[i]!, q), { failureSeverity: "warn" });
        }
      });
    } catch (error) {
      // A batch of the claimed job alone was that job's own run: its failure is counted, not run a second time.
      if (error instanceof LeaseLostError || stopped || held === 1) throw error;
      // The class only; the claimed job's own run reports the failure if it is its own.
      if (!(error instanceof BatchRefused))
        logEvent("job.batch_rolled_back", "warn", {
          "ws.module": store.module,
          "ws.job.name": job.name,
          "error.type": errorClass(error),
        });
      return false;
    }
    if (held > 1)
      logEvent("job.batch_done", "info", {
        "ws.module": store.module,
        "ws.job.name": job.name,
        "ws.job.batch": held,
      });
    return true;
  }

  function execute(store: JobStore, handler: JobHandler, job: ClaimedJob): void {
    all += 1;
    if (job.heavy) {
      heavy += 1;
      heavyBySpace.set(job.householdId, (heavyBySpace.get(job.householdId) ?? 0) + 1);
    }
    const run = (async () => {
      try {
        await runJob(
          job.name,
          carrier(job),
          async () => {
            if (await completeBatch(store, handler, job)) return;
            await store.complete(job, owner, (q) => handler.run(context(handler, job), q));
          },
          { failureSeverity: "warn" },
        );
      } catch (error) {
        if (error instanceof LeaseLostError) {
          logEvent("job.lease_lost", "warn", { "ws.module": store.module, "ws.job.name": job.name });
          return;
        }
        // A job the stopping worker interrupted goes back as it was (ARC-02 FR 5): no attempt is used.
        if (stopped) {
          await store.release(job, owner).catch(() => undefined);
          return;
        }
        // A handler waiting for a precondition: back after a fixed delay with its attempt given back, while it is
        // younger than its bound; an older one is failed below, with backoff and attempts as any failure.
        if (error instanceof JobDeferred) {
          const outcome = await store
            .defer(job, owner, options.deferDelayMs ?? error.delayMs ?? DEFER_DELAY_MS, error.maxWaitMs)
            .catch(() => "lost" as const);
          if (outcome !== "expired") return;
        }
        const cls = errorClass(error);
        const outcome = await store
          .fail(job, owner, cls, delay(job.attempt), MAX_ATTEMPTS)
          .catch(() => "lost" as const);
        if (outcome === "dead") deadLettered(store.module, job.name, cls, job.attempt);
      }
    })().finally(() => {
      all -= 1;
      if (job.heavy) {
        heavy -= 1;
        const left = (heavyBySpace.get(job.householdId) ?? 1) - 1;
        if (left > 0) heavyBySpace.set(job.householdId, left);
        else heavyBySpace.delete(job.householdId);
      }
      inFlight.delete(run);
      // A space that found every slot busy has more work: a freed slot serves it now. Without this the idle worker
      // slept pollMs after such a pass, and a backlog went at one batch of `concurrency` per second (#915).
      for (const [h, modules] of slotWaiting) {
        const next = slotWanted.get(h) ?? new Set<string>();
        for (const m of modules) next.add(m);
        slotWanted.set(h, next);
      }
      if (slotWaiting.size > 0) {
        slotWaiting.clear();
        wakeNow?.();
      }
    });
    inFlight.add(run);
  }

  async function claimAndRun(
    store: JobStore,
    handlers: Map<string, JobHandler>,
    householdId: string,
    background: boolean,
    cap = Number.POSITIVE_INFINITY,
  ) {
    let started = 0;
    for (const isHeavy of [false, true]) {
      const free = isHeavy
        ? Math.min(
            heavyLimit - heavy,
            concurrency - all,
            heavyPerSpace - (heavyBySpace.get(householdId) ?? 0),
          )
        : concurrency - all;
      const names = [...handlers.values()]
        .filter((h) => (h.job.heavy === true) === isHeavy && (h.job.background === true) === background)
        .map((h) => h.job.name);
      if (names.length === 0) continue;
      if (free <= 0) {
        if (background) backgroundBlockedSince ??= clock();
        // Waits for a slot: served again, in this module only, at once when a job ends (below), not after pollMs.
        const waiting = slotWaiting.get(householdId) ?? new Set<string>();
        waiting.add(store.module);
        slotWaiting.set(householdId, waiting);
        continue;
      }
      const { claimed, exhausted } = await store.claim(householdId, {
        owner,
        names,
        heavy: isHeavy,
        limit: Math.min(free, cap),
        leaseMs: (name) => handlers.get(name)?.job.leaseMs ?? DEFAULT_LEASE_MS,
        maxAttempts: MAX_ATTEMPTS,
        // FR 5: the store also counts the space's heavy jobs other worker instances hold in this queue.
        ...(isHeavy ? { heavyPerSpace } : {}),
      });
      for (const job of exhausted) deadLettered(store.module, job.name, "LeaseExpired", job.attempts);
      for (const job of claimed) execute(store, handlers.get(job.name)!, job);
      started += claimed.length + exhausted.length;
      if (background && claimed.length > 0) backgroundBlockedSince = undefined;
    }
    if (started > 0) {
      active.add(householdId);
      lastSpace[background ? 1 : 0] = householdId;
    }
    return started;
  }

  /**
   * The sweep beside the passes: asks every space, module by module (a module's connection is reused) and one query at a
   * time, what is left to do, and names it to the next passes. It takes and changes nothing.
   */
  async function scout(households: readonly string[]): Promise<void> {
    let steps = 0;
    let failures = 0;
    let first: { error: unknown } | undefined;
    for (const [module, { store }] of byModule) {
      for (const householdId of households) {
        if (stopped) return;
        steps += 1;
        try {
          const work = await store.pendingWork!(householdId);
          if (work.events) wanted.add(householdId);
          else if (work.jobs) {
            // Jobs only: the next pass asks this module, not every module of the space.
            const modules = slotWanted.get(householdId) ?? new Set<string>();
            modules.add(module);
            slotWanted.set(householdId, modules);
          } else continue;
          wakeNow?.();
        } catch (error) {
          failures += 1;
          first ??= { error };
          logEvent("worker.space_failed", "warn", { "ws.module": module, "error.type": errorClass(error) });
        }
      }
    }
    if (first && failures === steps)
      logEvent("worker.pass_failed", "warn", { "error.type": errorClass(first.error) });
  }

  function startScout(households: readonly string[]): void {
    scouting = scout(households)
      .catch((error: unknown) => {
        logEvent("worker.pass_failed", "warn", { "error.type": errorClass(error) });
      })
      .finally(() => {
        scouting = undefined;
        // Asked for while it ran (a lost connection), or it took longer than `sweepMs`: the next one starts now.
        if (sweepAll || clock() - lastSweep >= sweepMs) wakeNow?.();
      });
  }

  // The spaces whose last step did work or found no free slot: they are served in the next pass too.
  let active = new Set<string>();

  async function pass(): Promise<number> {
    if (stopped || byModule.size === 0) return 0;
    const heard = wakeUps;
    let households = [...(await options.households())];
    if (households.length === 0) {
      slotWanted.clear();
      // No space, so nothing to go on with: what was asked for is dropped, or the loop would read the list without a
      // pause, and the first pass that finds a space sweeps. A wake-up that came during the reading is kept: the list
      // may be older than it, so the loop reads it again at once.
      if (wakeUps === heard) {
        wanted.clear();
        sweepAll = false;
        lastSweep = Number.NEGATIVE_INFINITY;
      }
      return 0;
    }
    // A light pass serves only the spaces with something to do; a sweep looks at them all (and sees what no wake-up
    // told: a job waiting for its `run_after`, a lost notification).
    const now = clock();
    let sweep = !options.wakeups || sweepAll || now - lastSweep >= sweepMs;
    if (sweep && scoutable) {
      // The sweep runs beside: this pass stays light. One due while another runs is left for after it.
      sweep = false;
      if (!scouting && !stopped) {
        sweepAll = false;
        lastSweep = now;
        startScout(households);
      }
    }
    const serve = new Set(wanted);
    wanted.clear();
    // The spaces that only waited for a slot: a pass asks the modules that waited, no other module and no outbox, unless
    // the space is also woken, active or swept (then all of its modules).
    const slotOnly = new Map(slotWanted);
    slotWanted.clear();
    if (sweep) {
      sweepAll = false;
      lastSweep = now;
    } else households = households.filter((h) => serve.has(h) || active.has(h) || slotOnly.has(h));
    const restricted = new Map<string, Set<string>>();
    if (!sweep)
      for (const [h, modules] of slotOnly) if (!serve.has(h) && !active.has(h)) restricted.set(h, modules);
    active = new Set();
    if (households.length === 0) return 0;
    // FR 5, fair distribution: spaces take turns — the pass starts with the space after the one that last started a job,
    // so one busy space cannot keep the others waiting; one that started nothing keeps its place in the turn. (A count
    // of passes was not a turn: a light pass serves only some spaces, and a busy one could come first again.)
    households.sort();
    const orderFor = (tier: number): string[] => {
      const last = lastSpace[tier];
      const after = last === undefined ? 0 : households.findIndex((h) => h > last);
      const start = after < 0 ? 0 : after;
      return [...households.slice(start), ...households.slice(0, start)];
    };
    // Modules take turns as well (round robin): a pass starts with the module after the one that last started a job.
    // In a fixed order the first module with a backlog (categorization after an import) took every free slot and the
    // modules after it (the journal hand-off a balance waits for) waited minutes (#1158). A plain rotation of the
    // first module per pass was not enough: a module right after a busy one got the slots in only one pass of
    // `modules.length`; with the turn kept, two modules with a backlog alternate whatever lies between them.
    // Two tiers (#1191): the pass offers the free slots to the foreground jobs of every module and space first, and
    // only what is left to the background jobs (`JobDefinition.background`). Round robin alone gave the hand-off half
    // of the slots while the categorization of the same rows had a backlog, and each job of it took twice as long.
    const modules = [...byModule.values()];
    let handled = 0;
    // A failure of one module × space step (its outbox, its job store) is logged and the pass goes on to the
    // others (ARC-02 FR 2): one space cannot keep the rest of the system waiting. Only when every step failed —
    // the database is away, not one space — does the pass fail as a whole, as before (`worker.pass_failed`).
    let steps = 0;
    let failures = 0;
    let first: { error: unknown } | undefined;
    const step = async (module: string, work: () => Promise<number>) => {
      steps += 1;
      try {
        handled += await work();
      } catch (error) {
        failures += 1;
        first ??= { error };
        // The module and the error class only: never the space, the message or the job data.
        logEvent("worker.space_failed", "warn", { "ws.module": module, "error.type": errorClass(error) });
      }
    };
    const availability = new Map<string, boolean>();
    const isAvailable = async (module: string): Promise<boolean> => {
      let available = availability.get(module);
      if (available !== undefined) return available;
      try {
        available = options.moduleAvailable ? await options.moduleAvailable(module) : true;
      } catch (error) {
        // The kill switch cannot be read: no job of the module is taken (the safe side); its events still go.
        logEvent("worker.module_failed", "warn", { "ws.module": module, "error.type": errorClass(error) });
        available = false;
      }
      availability.set(module, available);
      return available;
    };
    // Aging (#1269): a background tier that has asked for a slot in vain for `backgroundMaxWaitMs` gets one job before
    // the foreground tier in this pass; the foreground tier and then the rest of the background tier follow as usual.
    const aged =
      backgroundBlockedSince !== undefined && clock() - backgroundBlockedSince >= backgroundMaxWaitMs;
    const plan = aged ? [1, 0, 1] : [0, 1];
    for (const [position, tier] of plan.entries()) {
      const background = tier === 1;
      const agedTurn = aged && position === 0;
      agedLeft = agedTurn ? 1 : Number.POSITIVE_INFINITY;
      const ordered = orderFor(tier);
      // The outbox hand-over is part of the foreground tier; the background tier only claims, and only in the modules
      // that have a background job.
      const tierModules = background
        ? modules.filter((m) => [...m.handlers.values()].some((h) => h.job.background === true))
        : modules;
      if (tierModules.length === 0) continue;
      const first0 = nextModule[tier]! % tierModules.length;
      const orderedModules = tierModules.map((_, i) => tierModules[(first0 + i) % tierModules.length]!);
      for (const [k, { store, handlers }] of orderedModules.entries()) {
        const asked = (h: string) => restricted.get(h)?.has(store.module) ?? true;
        if (!ordered.some(asked)) continue;
        const available = await isAvailable(store.module);
        for (const householdId of ordered) {
          if (stopped) return handled;
          if (agedTurn && agedLeft <= 0) break;
          if (!asked(householdId)) continue;
          if (!background && !restricted.has(householdId))
            await step(store.module, async () => {
              const n = await dispatch(store, householdId);
              if (n > 0) active.add(householdId);
              return n;
            });
          if (available)
            await step(store.module, async () => {
              const n = await claimAndRun(store, handlers, householdId, background, agedLeft);
              if (agedTurn) agedLeft -= n;
              if (n > 0 && restricted.has(householdId)) {
                // The module has more to start: the next pass asks it again, not every module of the space.
                active.delete(householdId);
                const again = slotWanted.get(householdId) ?? new Set<string>();
                again.add(store.module);
                slotWanted.set(householdId, again);
              }
              if (n > 0) nextModule[tier] = (first0 + k + 1) % tierModules.length;
              return n;
            });
        }
      }
    }
    if (first && failures === steps) throw first.error;
    return handled;
  }

  const worker: Worker = {
    owner,
    tick() {
      current ??= pass().finally(() => {
        current = undefined;
      });
      return current;
    },
    async idle() {
      while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
    },
    start() {
      const loop = (wait: number) => {
        if (stopped) return;
        waiting = true;
        wakeNow = () => {
          // A wake-up ends the wait of an idle worker at once; a pass that runs picks the space up in the next one.
          if (!waiting || !timer) return;
          clearTimeout(timer);
          loop(0);
        };
        timer = setTimeout(() => {
          waiting = false;
          void worker
            .tick()
            .then((handled) => {
              // A sweep asked for while one runs waits for its end, which wakes the loop.
              const more = handled > 0 || wanted.size > 0 || slotWanted.size > 0 || (sweepAll && !scouting);
              loop(more ? 0 : pollMs);
            })
            .catch((error: unknown) => {
              // The database may be away for a moment; the next pass tries again, not at once. The class only.
              logEvent("worker.pass_failed", "warn", { "error.type": errorClass(error) });
              loop(pollMs);
            });
        }, wait);
      };
      loop(0);
    },
    async stop() {
      stopped = true;
      unsubscribe?.();
      if (timer) clearTimeout(timer);
      abort.abort();
      await current?.catch(() => undefined);
      await scouting;
      await worker.idle();
    },
    get running() {
      return { all, heavy };
    },
  };
  return worker;
}

/** FR 4, criterion «Задачі в черзі невдалих»: an «error» event for each job in the dead-letter queue, no space data. */
function deadLettered(module: string, name: string, cls: string, attempts: number): void {
  logEvent("job.dead_lettered", "error", {
    "ws.module": module,
    "ws.job.name": name,
    "error.type": cls,
    "ws.job.attempts": attempts,
  });
}
