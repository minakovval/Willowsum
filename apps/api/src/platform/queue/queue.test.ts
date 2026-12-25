import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { HouseholdQueryRunner } from "../db/module-db.ts";
import { exportedText, testTelemetryForFile } from "../telemetry/testing.ts";
import {
  DEFER_DELAY_MS,
  DEFER_MAX_WAIT_MS,
  JobDeferred,
  MAX_ATTEMPTS,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  createWorker,
  defineJob,
  defineJobHandler,
  retryDelayMs,
  type ClaimedJob,
  type JobStore,
} from "./index.ts";

/**
 * A job store kept in memory: the worker and the module's handler run unchanged over a store that is not
 * PostgreSQL (ARC-04 FR 1 — a managed queue can replace the PostgreSQL one without changes in the modules).
 */
function memoryStore(
  module: string,
  deferOutcome: "deferred" | "expired" | "lost" | "throw" = "deferred",
): JobStore & {
  jobs: Map<string, ClaimedJob & { state: string; attempts: number }>;
  calls: { op: string; delayMs: number; maxWaitMs?: number }[];
} {
  const calls: { op: string; delayMs: number; maxWaitMs?: number }[] = [];
  const jobs = new Map<string, ClaimedJob & { state: string; attempts: number }>();
  const q = {
    householdId: "",
    query: async () => ({ rows: [], rowCount: 0 }),
  } as unknown as HouseholdQueryRunner;
  return {
    module,
    jobs,
    calls,
    claim: async (householdId, r) => {
      const claimed: ClaimedJob[] = [];
      for (const job of jobs.values())
        if (
          job.householdId === householdId &&
          job.state === "queued" &&
          job.heavy === r.heavy &&
          claimed.length < r.limit
        ) {
          job.state = "running";
          job.attempts += 1;
          claimed.push({ ...job, attempt: job.attempts });
        }
      return { claimed, exhausted: [] };
    },
    complete: async (job, _owner, work) => {
      await work({ ...q, householdId: job.householdId });
      jobs.get(job.id)!.state = "done";
    },
    fail: async (job, _owner, _cls, delay, max) => {
      calls.push({ op: "fail", delayMs: delay });
      const stored = jobs.get(job.id)!;
      stored.state = stored.attempts >= max ? "dead" : "queued";
      return stored.state === "dead" ? "dead" : "retry";
    },
    defer: async (job, _owner, delayMs, maxWaitMs) => {
      calls.push({ op: "defer", delayMs, maxWaitMs });
      if (deferOutcome === "throw") throw new Error("database away");
      if (deferOutcome !== "deferred") return deferOutcome;
      const stored = jobs.get(job.id)!;
      stored.state = "queued";
      stored.attempts = Math.max(stored.attempts - 1, 0);
      return "deferred";
    },
    release: async (job) => {
      const stored = jobs.get(job.id)!;
      stored.state = "queued";
      stored.attempts -= 1;
    },
    enqueue: async (householdId, job) => {
      const id = `${householdId}/${job.name}/${job.key}`;
      if (jobs.has(id)) return false;
      jobs.set(id, {
        id,
        householdId,
        name: job.name,
        key: job.key,
        payload: job.payload,
        heavy: job.heavy,
        traceparent: job.traceparent,
        attempt: 0,
        state: "queued",
        attempts: 0,
      });
      return true;
    },
    pendingEvents: async () => [],
    markDispatched: async () => undefined,
    purge: async () => ({ events: 0, jobs: 0 }),
  };
}

const telemetry = testTelemetryForFile();

const sum = defineJob({ name: "reports.sum", schema: z.object({ n: z.number().int() }) });
const big = defineJob({ name: "reports.big", schema: z.object({ n: z.number().int() }), heavy: true });

describe("ARC-04@poc: retries and the job interface", () => {
  it("ARC-04@poc FR 4: up to 8 attempts with an exponential delay — 10 s, doubling, at most one hour", () => {
    expect(MAX_ATTEMPTS).toBe(8);
    expect([1, 2, 3, 4, 5, 6, 7].map(retryDelayMs)).toEqual(
      [10, 20, 40, 80, 160, 320, 640].map((s) => s * 1000),
    );
    expect(RETRY_BASE_MS).toBe(10_000);
    expect(retryDelayMs(100)).toBe(RETRY_MAX_MS);
  });

  it("job names are <module>.<job>; a module runs only its own jobs; a consumer must run the job it subscribes with", () => {
    expect(() => defineJob({ name: "Reports sum", schema: z.object({}) })).toThrow("<module>.<job>");
    expect(() => defineJob({ name: "reports.sum", schema: z.object({}), leaseMs: 10 })).toThrow("leaseMs");
    const handler = defineJobHandler({ job: sum, run: async () => undefined });
    expect(() =>
      createWorker({
        queues: [{ store: memoryStore("budget"), handlers: [handler] }],
        households: async () => [],
      }),
    ).toThrow("only jobs named «budget.…»");
    expect(() =>
      createWorker({
        queues: [{ store: memoryStore("reports"), handlers: [] }],
        subscriptions: [{ event: { name: "ledger.posted", version: 1 }, consumer: "reports", job: sum }],
        households: async () => [],
      }),
    ).toThrow("which it does not run");
    expect(() => createWorker({ queues: [], households: async () => [], heavyLimit: 0 })).toThrow(
      "heavyLimit",
    );
  });

  it("ARC-04@poc FR 1: the worker and an unchanged module handler run over a store that is not PostgreSQL", async () => {
    const store = memoryStore("reports");
    const seen: number[] = [];
    const handler = defineJobHandler({
      job: sum,
      run: async (job) => {
        seen.push(job.payload.n);
      },
    });
    await store.enqueue("h1", {
      name: sum.name,
      key: "a",
      payload: { n: 2 },
      heavy: false,
      traceparent: null,
    });
    const worker = createWorker({ queues: [{ store, handlers: [handler] }], households: async () => ["h1"] });
    await worker.tick();
    await worker.idle();
    expect(seen).toEqual([2]);
    expect(store.jobs.get("h1/reports.sum/a")!.state).toBe("done");
  });

  it("ARC-04@poc FR 5: one shared limit of heavy jobs across spaces; the rest of the capacity serves light jobs", async () => {
    const store = memoryStore("reports");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const handlers = [sum, big].map((job) => defineJobHandler({ job, run: () => gate }));
    for (const h of ["h1", "h2"])
      for (const [job, key] of [
        [big, "1"],
        [big, "2"],
        [sum, "1"],
      ] as const)
        await store.enqueue(h, {
          name: job.name,
          key,
          payload: { n: 1 },
          heavy: job.heavy === true,
          traceparent: null,
        });
    const worker = createWorker({
      queues: [{ store, handlers }],
      households: async () => ["h1", "h2"],
      heavyLimit: 1,
      concurrency: 3,
    });
    await worker.tick();
    expect(worker.running).toEqual({ all: 3, heavy: 1 });
    release();
    await worker.idle();
    for (let i = 0; i < 4; i++) {
      await worker.tick();
      expect(worker.running.heavy).toBeLessThanOrEqual(1);
      await worker.idle();
    }
    expect([...store.jobs.values()].every((j) => j.state === "done")).toBe(true);
  });
});

describe("ARC-04@poc FR 5 / #1158: a module with a backlog does not keep the module after it without a slot", () => {
  it("ARC-04@poc FR 5: two passes are enough for the second module's job to run behind a first module with six jobs and two slots", async () => {
    const first = memoryStore("reports");
    const second = memoryStore("ledger");
    // The first module's jobs hold their slots until the gate opens; a new gate for each pass.
    let gate = Promise.resolve();
    let open = (): void => undefined;
    const close = (): void => {
      gate = new Promise<void>((r) => (open = r));
    };
    const handle = (job: typeof sum) => defineJobHandler({ job, run: () => gate });
    const other = defineJob({ name: "ledger.hand-off", schema: z.object({ n: z.number().int() }) });
    for (let i = 0; i < 6; i++)
      await first.enqueue("h1", {
        name: sum.name,
        key: String(i),
        payload: { n: i },
        heavy: false,
        traceparent: null,
      });
    await second.enqueue("h1", {
      name: other.name,
      key: "1",
      payload: { n: 1 },
      heavy: false,
      traceparent: null,
    });
    const worker = createWorker({
      queues: [
        { store: first, handlers: [handle(sum)] },
        { store: second, handlers: [defineJobHandler({ job: other, run: async () => undefined })] },
      ],
      households: async () => ["h1"],
      concurrency: 2,
    });
    for (let i = 0; i < 2; i++) {
      close();
      await worker.tick();
      open();
      await worker.idle();
    }
    expect([...second.jobs.values()].map((j) => j.state)).toEqual(["done"]);
    expect([...first.jobs.values()].filter((j) => j.state === "done").length).toBeLessThan(6);
  });

  it("ARC-04@poc FR 5: modules take turns, so the module right after a busy one waits one pass, not one pass per module", async () => {
    // Registration order as in wiring.ts: modules with nothing to do, then the busy one, then the one that starves.
    // A rotation of the first module per pass served the last module first only once in four passes.
    const idle = [memoryStore("accounts"), memoryStore("audit")];
    const busy = memoryStore("reports");
    const last = memoryStore("ledger");
    let gate = Promise.resolve();
    let open = (): void => undefined;
    const close = (): void => {
      gate = new Promise<void>((r) => (open = r));
    };
    const other = defineJob({ name: "ledger.hand-off", schema: z.object({ n: z.number().int() }) });
    const nothing = (module: string) =>
      defineJob({ name: `${module}.nothing`, schema: z.object({ n: z.number().int() }) });
    for (let i = 0; i < 6; i++)
      await busy.enqueue("h1", {
        name: sum.name,
        key: String(i),
        payload: { n: i },
        heavy: false,
        traceparent: null,
      });
    await last.enqueue("h1", {
      name: other.name,
      key: "1",
      payload: { n: 1 },
      heavy: false,
      traceparent: null,
    });
    const worker = createWorker({
      queues: [
        ...idle.map((store) => ({
          store,
          handlers: [defineJobHandler({ job: nothing(store.module), run: async () => undefined })],
        })),
        { store: busy, handlers: [defineJobHandler({ job: sum, run: () => gate })] },
        { store: last, handlers: [defineJobHandler({ job: other, run: async () => undefined })] },
      ],
      households: async () => ["h1"],
      concurrency: 2,
    });
    for (let i = 0; i < 2; i++) {
      close();
      await worker.tick();
      open();
      await worker.idle();
    }
    expect([...last.jobs.values()].map((j) => j.state)).toEqual(["done"]);
    expect([...busy.jobs.values()].filter((j) => j.state === "done").length).toBeLessThan(6);
  });
});

describe("ARC-04@poc FR 5 / #1191: a background job never keeps a foreground job without a slot", () => {
  // Registration order as in wiring.ts: categorization (the backlog of an import, background) before transactions (the
  // journal hand-off a balance waits for, foreground). Four slots as the worker's default.
  const created = defineJob({
    name: "categorization.transaction-created",
    schema: z.object({ n: z.number().int() }),
    background: true,
  });
  const handOff = defineJob({ name: "transactions.hand-off", schema: z.object({ n: z.number().int() }) });
  const put = (store: ReturnType<typeof memoryStore>, job: { name: string }, n: number) =>
    store.enqueue("h1", { name: job.name, key: String(n), payload: { n }, heavy: false, traceparent: null });
  const done = (store: ReturnType<typeof memoryStore>) =>
    [...store.jobs.values()].filter((j) => j.state === "done").length;

  function setUp() {
    const categorization = memoryStore("categorization");
    const transactions = memoryStore("transactions");
    // Every job holds its slot until the gate opens (so a quick hand-off does not free a slot in the middle of a pass
    // and let the backlog in by timing); a new gate for each pass.
    let gate = Promise.resolve();
    let open = (): void => undefined;
    const close = (): void => {
      gate = new Promise<void>((r) => (open = r));
    };
    const started: string[] = [];
    const worker = createWorker({
      queues: [
        {
          store: categorization,
          handlers: [
            defineJobHandler({
              job: created,
              run: async (job) => {
                started.push(`${job.key}`);
                await gate;
              },
            }),
          ],
        },
        { store: transactions, handlers: [defineJobHandler({ job: handOff, run: () => gate })] },
      ],
      households: async () => ["h1"],
      concurrency: 4,
    });
    const pass = async (): Promise<void> => {
      close();
      await worker.tick();
      open();
      await worker.idle();
    };
    return { categorization, transactions, worker, pass, close, open: () => open(), started };
  }

  it("ARC-04@poc FR 5: eight hand-off jobs behind a categorization backlog of twenty are done in two passes of four slots", async () => {
    const { categorization, transactions, pass, started } = setUp();
    for (let i = 0; i < 20; i++) await put(categorization, created, i);
    for (let i = 0; i < 8; i++) await put(transactions, handOff, i);
    await pass();
    expect(done(transactions)).toBe(4);
    await pass();
    expect(done(transactions)).toBe(8);
    // No slot was left over for the backlog while a hand-off waited: nothing of it started, all twenty are queued.
    expect(started).toEqual([]);
    expect([...categorization.jobs.values()].filter((j) => j.state === "queued")).toHaveLength(20);
  });

  it("ARC-04@poc FR 5: with no foreground job the background backlog takes every slot (no slot stays idle)", async () => {
    const { categorization, worker, close, open, started } = setUp();
    for (let i = 0; i < 20; i++) await put(categorization, created, i);
    close();
    await worker.tick();
    expect(started).toHaveLength(4);
    expect(worker.running.all).toBe(4);
    open();
    await worker.idle();
  });

  it("ARC-04@poc FR 5: a hand-off enqueued while the backlog runs takes a slot of the next pass, ahead of the backlog's queued jobs", async () => {
    const { categorization, transactions, pass, started } = setUp();
    for (let i = 0; i < 20; i++) await put(categorization, created, i);
    await pass(); // the first four of the backlog ran
    await put(transactions, handOff, 1);
    const before = started.length;
    await pass();
    expect(done(transactions)).toBe(1);
    expect(started.length - before).toBe(3);
  });
});

describe("ARC-04@poc FR 5 / #1158 (security review): the turn survives a pass that does not start with the first module", () => {
  it("ARC-04@poc FR 5: after the turn moved on, the next pass goes to the module after the one that ran, not after its place in the rotated list", async () => {
    // One slot, three modules in a row. Pass 1: b runs (turn -> c). Pass 2: c runs (turn -> a). Then a gets work
    // while b still has a backlog: pass 3 must serve a, not b.
    let gate = Promise.resolve();
    let open = (): void => undefined;
    const close = (): void => {
      gate = new Promise<void>((r) => (open = r));
    };
    const turn = async (): Promise<void> => {
      close();
      await worker.tick();
      open();
      await worker.idle();
    };
    const stores = ["a", "b", "c"].map((m) => memoryStore(m));
    const jobs = stores.map((s) =>
      defineJob({ name: `${s.module}.turn`, schema: z.object({ n: z.number().int() }) }),
    );
    const add = (i: number, key: string) =>
      stores[i]!.enqueue("h1", {
        name: jobs[i]!.name,
        key,
        payload: { n: 1 },
        heavy: false,
        traceparent: null,
      });
    await add(1, "1");
    await add(1, "2");
    await add(2, "1");
    const worker = createWorker({
      queues: stores.map((store, i) => ({
        store,
        handlers: [defineJobHandler({ job: jobs[i]!, run: () => gate })],
      })),
      households: async () => ["h1"],
      concurrency: 1,
    });
    const done = (i: number) => [...stores[i]!.jobs.values()].filter((j) => j.state === "done").length;
    await turn();
    expect([done(0), done(1), done(2)]).toEqual([0, 1, 0]);
    await turn();
    expect([done(0), done(1), done(2)]).toEqual([0, 1, 1]);
    await add(0, "1");
    await turn();
    expect([done(0), done(1), done(2)]).toEqual([1, 1, 1]);
  });
});

/** A database error of one space: its message names the space, so the log must carry only the class. */
class StoreUnavailableError extends Error {}

describe("ARC-04@poc FR 2: with wake-ups a pass serves the spaces that have work, a sweep serves all", () => {
  it("ARC-04@poc FR 2: a light pass asks only the woken space; the sweep of the interval asks every space", async () => {
    const store = memoryStore("reports");
    const asked: string[] = [];
    const claim = store.claim.bind(store);
    store.claim = async (h, r) => {
      asked.push(h);
      return claim(h, r);
    };
    const handler = defineJobHandler({ job: sum, run: async () => undefined });
    const spaces = Array.from({ length: 50 }, (_, i) => `h${i}`);
    let wake: ((h: string | null) => void) | undefined;
    const worker = createWorker({
      queues: [{ store, handlers: [handler] }],
      households: async () => spaces,
      wakeups: { subscribe: (l) => ((wake = l), () => undefined) },
      sweepMs: 60_000,
    });
    await worker.tick();
    expect(new Set(asked).size).toBe(50); // the first pass is a sweep
    asked.length = 0;
    await worker.tick();
    expect(asked).toEqual([]); // nobody woken, nobody had work: no query at all
    await store.enqueue("h7", {
      name: sum.name,
      key: "a",
      payload: { n: 1 },
      heavy: false,
      traceparent: null,
    });
    wake?.("h7");
    expect(await worker.tick()).toBe(1);
    await worker.idle();
    expect(asked).toEqual(["h7"]);
    expect(store.jobs.get("h7/reports.sum/a")!.state).toBe("done");
    asked.length = 0;
    wake?.(null); // a lost connection: everything may have changed
    await worker.tick();
    expect(new Set(asked).size).toBe(50);
  });
});

describe("ARC-02@poc FR 2 / ARC-04@poc: a failure in one space does not stop the worker pass for the others", () => {
  const job = (key: string) => ({ name: sum.name, key, payload: { n: 1 }, heavy: false, traceparent: null });
  const failFor = (store: JobStore, method: "claim" | "pendingEvents", householdId: string): void => {
    const original = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
    (store as unknown as Record<string, unknown>)[method] = async (h: string, ...rest: unknown[]) => {
      if (h === householdId) throw new StoreUnavailableError(`claim failed for household ${householdId}`);
      return original(h, ...rest);
    };
  };

  it("ARC-02@poc FR 2: a store that throws for one space — the other spaces and a later module are served in the same pass", async () => {
    const reports = memoryStore("reports");
    const ledger = memoryStore("ledger");
    const seen: string[] = [];
    const reportsHandler = defineJobHandler({
      job: sum,
      run: async (j) => void seen.push(`reports/${j.householdId}`),
    });
    const posting = defineJob({ name: "ledger.post", schema: z.object({ n: z.number().int() }) });
    const ledgerHandler = defineJobHandler({
      job: posting,
      run: async (j) => void seen.push(`ledger/${j.householdId}`),
    });
    for (const h of ["h1", "h2", "h3"]) {
      await reports.enqueue(h, job("a"));
      await ledger.enqueue(h, { ...job("a"), name: posting.name });
    }
    failFor(reports, "claim", "h2");
    failFor(ledger, "pendingEvents", "h1");
    const worker = createWorker({
      queues: [
        { store: reports, handlers: [reportsHandler] },
        { store: ledger, handlers: [ledgerHandler] },
      ],
      households: async () => ["h1", "h2", "h3"],
    });
    // The first pass starts with h1: reports fails on h2 (claim), ledger fails on h1 (its outbox) — h1's ledger
    // jobs are still taken, since the outbox and the job queue are separate steps.
    expect(await worker.tick()).toBe(5);
    await worker.idle();
    expect(seen.sort()).toEqual(["ledger/h1", "ledger/h2", "ledger/h3", "reports/h1", "reports/h3"]);
    expect(reports.jobs.get("h2/reports.sum/a")!.state).toBe("queued");

    // One warning per failed step: the module and the error class — never the space or the message.
    const failed = telemetry.memory.logRecords().filter((r) => r.body === "worker.space_failed");
    expect(failed.map((r) => [r.severityText, r.attributes])).toEqual([
      ["WARN", { "ws.module": "reports", "error.type": "StoreUnavailableError" }],
      ["WARN", { "ws.module": "ledger", "error.type": "StoreUnavailableError" }],
    ]);
    const text = await exportedText(telemetry);
    expect(text).not.toContain("household h");
  });

  it("ARC-02@poc FR 2: when every step fails (the database is away), the pass fails as a whole (a systematic failure is not hidden)", async () => {
    const store = memoryStore("reports");
    for (const h of ["h1", "h2"]) {
      failFor(store, "pendingEvents", h);
      failFor(store, "claim", h);
    }
    const worker = createWorker({
      queues: [{ store, handlers: [defineJobHandler({ job: sum, run: async () => undefined })] }],
      households: async () => ["h1", "h2"],
    });
    await expect(worker.tick()).rejects.toBeInstanceOf(StoreUnavailableError);
    expect(telemetry.memory.logRecords().filter((r) => r.body === "worker.space_failed")).toHaveLength(4);
  });

  it("ARC-02@poc FR 2: a module whose kill switch cannot be read takes no jobs; the next module is still served", async () => {
    const reports = memoryStore("reports");
    const ledger = memoryStore("ledger");
    const posting = defineJob({ name: "ledger.post", schema: z.object({ n: z.number().int() }) });
    const seen: string[] = [];
    await reports.enqueue("h1", job("a"));
    await ledger.enqueue("h1", { ...job("a"), name: posting.name });
    const worker = createWorker({
      queues: [
        {
          store: reports,
          handlers: [defineJobHandler({ job: sum, run: async () => void seen.push("reports") })],
        },
        {
          store: ledger,
          handlers: [defineJobHandler({ job: posting, run: async () => void seen.push("ledger") })],
        },
      ],
      households: async () => ["h1"],
      moduleAvailable: async (module) => {
        if (module === "reports") throw new StoreUnavailableError("flags table unavailable");
        return true;
      },
    });
    expect(await worker.tick()).toBe(1);
    await worker.idle();
    expect(seen).toEqual(["ledger"]);
    expect(reports.jobs.get("h1/reports.sum/a")!.state).toBe("queued");
    const failed = telemetry.memory.logRecords().filter((r) => r.body === "worker.module_failed");
    expect(failed.map((r) => r.attributes)).toEqual([
      { "ws.module": "reports", "error.type": "StoreUnavailableError" },
    ]);
  });
});

describe("ARC-02@poc FR 2: reviewer checks of the «all steps failed» rule and the kill-switch path", () => {
  const job = (key: string) => ({ name: sum.name, key, payload: { n: 1 }, heavy: false, traceparent: null });

  it("ARC-02@poc FR 2: one step that works is enough — the pass resolves and runs that space's job in its own space", async () => {
    const store = memoryStore("reports");
    await store.enqueue("h2", job("a"));
    const claim = store.claim.bind(store);
    store.pendingEvents = async () => {
      throw new StoreUnavailableError("outbox down for household h1");
    };
    store.claim = async (h, r) => {
      if (h === "h1") throw new StoreUnavailableError("claim failed for household h1");
      return claim(h, r);
    };
    const seen: string[] = [];
    const worker = createWorker({
      queues: [
        {
          store,
          handlers: [defineJobHandler({ job: sum, run: async (j) => void seen.push(j.householdId) })],
        },
      ],
      households: async () => ["h1", "h2"],
    });
    // 4 steps, 3 failed: not a systematic failure, so the pass does not reject.
    expect(await worker.tick()).toBe(1);
    await worker.idle();
    expect(seen).toEqual(["h2"]);
    expect(telemetry.memory.logRecords().filter((r) => r.body === "worker.space_failed")).toHaveLength(3);
    expect(await exportedText(telemetry)).not.toContain("household h");
  });

  it("ARC-02@poc FR 2: an unreadable kill switch still hands the module's events over, takes none of its jobs, and logs no message", async () => {
    const reports = memoryStore("reports");
    const ledger = memoryStore("ledger");
    const posting = defineJob({ name: "ledger.post", schema: z.object({ n: z.number().int() }) });
    await reports.enqueue("h1", job("a"));
    const dispatched: string[] = [];
    reports.pendingEvents = async (h) =>
      h === "h1" && dispatched.length === 0
        ? [{ id: "e1", name: "reports.done", version: 1, payload: { n: 1 }, traceparent: null }]
        : [];
    reports.markDispatched = async (_h, ids) => void dispatched.push(...ids);
    const seen: string[] = [];
    const worker = createWorker({
      queues: [
        {
          store: reports,
          handlers: [defineJobHandler({ job: sum, run: async () => void seen.push("reports") })],
        },
        {
          store: ledger,
          handlers: [defineJobHandler({ job: posting, run: async () => void seen.push("ledger") })],
        },
      ],
      subscriptions: [{ event: { name: "reports.done", version: 1 }, consumer: "ledger", job: posting }],
      households: async () => ["h1"],
      moduleAvailable: async (module) => {
        if (module === "reports") throw new StoreUnavailableError("flags table unavailable for household h1");
        return true;
      },
    });
    await worker.tick();
    await worker.idle();
    expect(dispatched).toEqual(["e1"]);
    expect(seen).toEqual(["ledger"]);
    expect(reports.jobs.get("h1/reports.sum/a")!.state).toBe("queued");
    expect(await exportedText(telemetry)).not.toContain("household h");
  });
});

describe("ARC-04@poc FR 2 / ARC-02@poc FR 2: wake-ups never serve a space outside the worker's list and never leave one unserved", () => {
  const job = (key: string) => ({ name: sum.name, key, payload: { n: 1 }, heavy: false, traceparent: null });
  function setup(
    spaces: string[],
    extra: { concurrency?: number; sweepMs?: number; run?: () => Promise<void> } = {},
  ) {
    const store = memoryStore("reports");
    const asked: string[] = [];
    const claim = store.claim.bind(store);
    store.claim = async (h, r) => {
      asked.push(h);
      return claim(h, r);
    };
    let wake: ((h: string | null) => void) | undefined;
    const worker = createWorker({
      queues: [
        { store, handlers: [defineJobHandler({ job: sum, run: extra.run ?? (async () => undefined) })] },
      ],
      households: async () => spaces,
      wakeups: { subscribe: (l) => ((wake = l), () => undefined) },
      sweepMs: extra.sweepMs ?? 60_000,
      ...(extra.concurrency ? { concurrency: extra.concurrency, heavyLimit: 1 } : {}),
    });
    return { store, asked, worker, wake: (h: string | null) => wake?.(h) };
  }

  it("ARC-04@poc FR 2: a wake-up naming a space that is not in the worker's list of spaces is never served", async () => {
    const { asked, worker, wake } = setup(["h1", "h2"]);
    await worker.tick(); // the first pass is a sweep
    asked.length = 0;
    wake("00000000-0000-4000-8000-000000000000");
    await worker.tick();
    expect(asked).toEqual([]);
  });

  it("ARC-04@poc FR 2: a wake-up is used once: a woken space with nothing to do is not asked again in the next light pass", async () => {
    const { asked, worker, wake } = setup(["h1", "h2"]);
    await worker.tick();
    asked.length = 0;
    wake("h1");
    await worker.tick();
    expect(asked).toEqual(["h1"]);
    asked.length = 0;
    await worker.tick();
    expect(asked).toEqual([]);
  });

  it("ARC-04@poc FR 2: a space with work and no wake-up is served by the sweep once sweepMs has passed", async () => {
    const { store, asked, worker } = setup(["h1", "h2", "h3"], { sweepMs: 30 });
    await worker.tick();
    await store.enqueue("h3", job("late")); // e.g. a retry whose run_after came: nothing notifies it
    asked.length = 0;
    await worker.tick();
    expect(asked).toEqual([]);
    await new Promise((r) => setTimeout(r, 40));
    await worker.tick();
    await worker.idle();
    expect(new Set(asked)).toEqual(new Set(["h1", "h2", "h3"]));
    expect(store.jobs.get("h3/reports.sum/late")!.state).toBe("done");
  });

  it("ARC-04@poc FR 2: a space whose step started work is served in the next pass without a new wake-up", async () => {
    const { store, asked, worker, wake } = setup(["h1", "h2"], { concurrency: 2 });
    await worker.tick();
    for (const k of ["a", "b", "c", "d"]) await store.enqueue("h2", job(k));
    wake("h2");
    await worker.tick(); // takes 2 of 4 (two slots)
    await worker.idle();
    asked.length = 0;
    await worker.tick(); // no wake-up: h2 is served because its last step did work
    await worker.idle();
    expect(asked).toEqual(["h2"]);
    expect([...store.jobs.values()].every((j) => j.state === "done")).toBe(true);
  });

  it("ARC-04@poc FR 2: a woken space that found no free slot is served in the next pass without a new wake-up", async () => {
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((r) => (release = r));
    let first = true;
    const { store, asked, worker, wake } = setup(["h1", "h2"], {
      concurrency: 1,
      run: async () => {
        if (first) {
          first = false;
          await blocked;
        }
      },
    });
    await worker.tick();
    await store.enqueue("h1", job("slow"));
    wake("h1");
    await worker.tick(); // h1's job holds the only slot
    await store.enqueue("h2", job("waits"));
    wake("h2");
    await worker.tick(); // no free slot for h2
    release!();
    await worker.idle();
    asked.length = 0;
    await worker.tick();
    await worker.idle();
    expect(asked).toContain("h2");
    expect(store.jobs.get("h2/reports.sum/waits")!.state).toBe("done");
  });

  it("ARC-04@poc FR 2: a space whose outbox step handed events over is served in the next pass, so a consumer listed before the producer takes the job", async () => {
    const posting = defineJob({ name: "budget.posting", schema: z.object({ n: z.number().int() }) });
    const consumer = memoryStore("budget");
    const producer = memoryStore("reports");
    let pending = [{ id: "e1", name: "reports.done", version: 1, payload: { n: 1 }, traceparent: null }];
    producer.pendingEvents = async (h) => (h === "h2" ? pending : []);
    producer.markDispatched = async () => void (pending = []);
    const worker = createWorker({
      queues: [
        { store: consumer, handlers: [defineJobHandler({ job: posting, run: async () => undefined })] },
        { store: producer, handlers: [] },
      ],
      subscriptions: [{ event: { name: "reports.done", version: 1 }, consumer: "budget", job: posting }],
      households: async () => ["h1", "h2"],
      wakeups: { subscribe: () => () => undefined },
      sweepMs: 60_000,
    });
    await worker.tick(); // the sweep hands the event over after the consumer's step of this pass
    expect(consumer.jobs.get("h2/budget.posting/e1")!.state).toBe("queued");
    await worker.tick(); // no wake-up (the memory store sends none)
    await worker.idle();
    expect(consumer.jobs.get("h2/budget.posting/e1")!.state).toBe("done");
  });

  it("ARC-04@poc FR 2: a wake-up ends the idle wait of a started worker at once, not after pollMs", async () => {
    const store = memoryStore("reports");
    let wake: ((h: string | null) => void) | undefined;
    const worker = createWorker({
      queues: [{ store, handlers: [defineJobHandler({ job: sum, run: async () => undefined })] }],
      households: async () => ["h1", "h2"],
      wakeups: { subscribe: (l) => ((wake = l), () => undefined) },
      sweepMs: 60_000,
      pollMs: 60_000,
    });
    worker.start();
    try {
      await new Promise((r) => setTimeout(r, 50)); // the first sweep is done; the worker waits pollMs
      await store.enqueue("h2", job("now"));
      wake?.("h2");
      await expect
        .poll(() => store.jobs.get("h2/reports.sum/now")!.state, { timeout: 1_000, interval: 10 })
        .toBe("done");
    } finally {
      await worker.stop();
    }
  });
  it("ARC-04@poc FR 2: a backlog longer than the free slots is drained as jobs end, not one batch per pollMs (#915)", async () => {
    // The FLW-41 AC4 flake: 58 audit jobs queued ahead of a new transaction's job; with every slot busy a pass started
    // nothing and the worker slept pollMs (1 s), so the backlog went at one batch of `concurrency` per second.
    const store = memoryStore("reports");
    let wake: ((h: string | null) => void) | undefined;
    const worker = createWorker({
      queues: [
        {
          store,
          handlers: [defineJobHandler({ job: sum, run: async () => new Promise((r) => setTimeout(r, 20)) })],
        },
      ],
      households: async () => ["h1"],
      wakeups: { subscribe: (l) => ((wake = l), () => undefined) },
      concurrency: 2,
      sweepMs: 60_000,
      pollMs: 60_000,
    });
    worker.start();
    try {
      await new Promise((r) => setTimeout(r, 50)); // the first sweep is done; the worker waits pollMs
      for (let i = 0; i < 12; i++) await store.enqueue("h1", job(`n${i}`));
      wake?.("h1");
      await expect
        .poll(() => [...store.jobs.values()].filter((j) => j.state === "done").length, {
          timeout: 3_000,
          interval: 20,
        })
        .toBe(12);
    } finally {
      await worker.stop();
    }
  });
});

describe("ARC-04@poc FR 5 / #1743: a freed slot is offered to the module that waited, not to every module of the space", () => {
  it("ARC-04@poc FR 5: a backlog of one module drains with a few asks of the ten idle modules, not one ask per finished job", async () => {
    // On a CI runner every round trip costs ~1 ms: a pass over all modules per freed slot (about 60 round trips) kept a
    // backlog of 1 000 hand-offs at ~4 jobs a second (PR 1743, ACC-POC-09 closing balances). Idle modules are asked at
    // the wake-up and by the sweep only.
    const busy = memoryStore("reports");
    const idle = Array.from({ length: 10 }, (_, i) => memoryStore(`idle${i}`));
    let asks = 0;
    for (const store of idle) {
      const claim = store.claim.bind(store);
      const pending = store.pendingEvents.bind(store);
      store.claim = async (h, r) => (asks++, claim(h, r));
      store.pendingEvents = async (h, n) => (asks++, pending(h, n));
    }
    let wake: ((h: string | null) => void) | undefined;
    const worker = createWorker({
      queues: [
        {
          store: busy,
          handlers: [defineJobHandler({ job: sum, run: async () => new Promise((r) => setTimeout(r, 5)) })],
        },
        ...idle.map((store, i) => ({
          store,
          handlers: [
            defineJobHandler({
              job: defineJob({ name: `idle${i}.noop`, schema: z.object({ n: z.number().int() }) }),
              run: async () => undefined,
            }),
          ],
        })),
      ],
      households: async () => ["h1"],
      wakeups: { subscribe: (l) => ((wake = l), () => undefined) },
      concurrency: 2,
      sweepMs: 60_000,
      pollMs: 60_000,
    });
    worker.start();
    try {
      await new Promise((r) => setTimeout(r, 50)); // the first sweep is done
      const before = asks;
      for (let i = 0; i < 40; i++)
        await busy.enqueue("h1", {
          name: sum.name,
          key: `n${i}`,
          payload: { n: 1 },
          heavy: false,
          traceparent: null,
        });
      wake?.("h1");
      await expect
        .poll(() => [...busy.jobs.values()].filter((j) => j.state === "done").length, {
          timeout: 3_000,
          interval: 10,
        })
        .toBe(40);
      // The wake-up's own pass asks every module (twenty asks, a few passes); 40 finished jobs must not ask 800 times.
      expect(asks - before).toBeLessThan(100);
    } finally {
      await worker.stop();
    }
  });
});

describe("ARC-04@accounts FR 5: a space's heavy jobs have their own limit, and spaces take turns", () => {
  const put = (store: ReturnType<typeof memoryStore>, h: string, job: typeof sum, key: string) =>
    store.enqueue(h, {
      name: job.name,
      key,
      payload: { n: 1 },
      heavy: job.heavy === true,
      traceparent: null,
    });

  it("ARC-04@accounts FR 5: a space with three imports runs one at a time; the other space's import takes the second heavy slot", async () => {
    const store = memoryStore("reports");
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const ran: string[] = [];
    const handlers = [
      defineJobHandler({
        job: big,
        run: async (job) => {
          ran.push(`${job.householdId}/${job.key}`);
          await gate;
        },
      }),
    ];
    for (const key of ["1", "2", "3"]) await put(store, "h1", big, key);
    await put(store, "h2", big, "1");
    const worker = createWorker({
      queues: [{ store, handlers }],
      households: async () => ["h1", "h2"],
      concurrency: 4,
    });
    await worker.tick();
    await worker.tick();
    // The defaults: two heavy jobs at a time, one of a space — h1's backlog never takes h2's place.
    expect(worker.running).toEqual({ all: 2, heavy: 2 });
    expect(ran.sort()).toEqual(["h1/1", "h2/1"]);
    open();
    await worker.idle();
    for (let i = 0; i < 4; i++) {
      await worker.tick();
      expect(worker.running.heavy).toBeLessThanOrEqual(1); // only h1 has work left: one at a time
      await worker.idle();
    }
    expect([...store.jobs.values()].every((j) => j.state === "done")).toBe(true);
  });

  it("ARC-04@accounts FR 5: limits are checked — heavyPerSpace between 1 and heavyLimit; one slot gives one heavy job of one space", () => {
    expect(() => createWorker({ queues: [], households: async () => [], heavyPerSpace: 0 })).toThrow(
      "heavyPerSpace",
    );
    expect(() =>
      createWorker({ queues: [], households: async () => [], heavyLimit: 2, heavyPerSpace: 3 }),
    ).toThrow("heavyPerSpace");
    // concurrency 1: the defaults shrink to fit (heavyLimit 1, heavyPerSpace 1) instead of refusing to start.
    expect(() => createWorker({ queues: [], households: async () => [], concurrency: 1 })).not.toThrow();
  });

  it("ARC-04@accounts FR 5: spaces take turns — after a pass with no free slot, the space that waited goes first, not the busy one", async () => {
    const store = memoryStore("reports");
    let open = (): void => undefined;
    let gate = Promise.resolve();
    const close = () => {
      gate = new Promise<void>((r) => (open = r));
    };
    const order: string[] = [];
    const handlers = [
      defineJobHandler({
        job: sum,
        run: async (job) => {
          order.push(job.householdId);
          await gate;
        },
      }),
    ];
    for (const key of ["1", "2", "3"]) await put(store, "h1", sum, key);
    await put(store, "h2", sum, "1");
    const worker = createWorker({
      queues: [{ store, handlers }],
      households: async () => ["h1", "h2"],
      concurrency: 1,
    });
    close();
    await worker.tick(); // h1 takes the only slot
    await worker.tick(); // no free slot: nobody starts (a count of passes moved on here and gave h1 the next turn)
    open();
    await worker.idle();
    await worker.tick(); // the turn is h2's (h1 may follow in the same pass once h2's job has ended)
    await worker.idle();
    expect(order.slice(0, 2)).toEqual(["h1", "h2"]);
  });

  it("ARC-04@accounts FR 5: a failed heavy job frees its space's place — the retry runs and nothing stays counted", async () => {
    const store = memoryStore("reports");
    let fails = 1;
    const handlers = [
      defineJobHandler({
        job: big,
        run: async () => {
          if (fails-- > 0) throw new Error("synthetic failure");
        },
      }),
    ];
    await put(store, "h1", big, "1");
    await put(store, "h1", big, "2");
    const worker = createWorker({
      queues: [{ store, handlers }],
      households: async () => ["h1"],
      retryDelayMs: () => 0,
    });
    for (let i = 0; i < 4; i++) {
      await worker.tick();
      expect(worker.running.heavy).toBeLessThanOrEqual(1);
      await worker.idle();
    }
    expect(worker.running).toEqual({ all: 0, heavy: 0 });
    expect([...store.jobs.values()].map((j) => j.state)).toEqual(["done", "done"]);
  });
});

describe("ARC-04@poc FR 5 / #1269: aging, the module turn and the space turn of the background tier", () => {
  const created = defineJob({
    name: "categorization.transaction-created",
    schema: z.object({ n: z.number().int() }),
    background: true,
  });
  const insight = defineJob({
    name: "insights.refresh",
    schema: z.object({ n: z.number().int() }),
    background: true,
  });
  const handOff = defineJob({ name: "transactions.hand-off", schema: z.object({ n: z.number().int() }) });
  const put = (store: ReturnType<typeof memoryStore>, householdId: string, name: string, n: number) =>
    store.enqueue(householdId, { name, key: String(n), payload: { n }, heavy: false, traceparent: null });

  /** Every job holds its slot until the gate opens; a pass is one tick, then the gate opens and the jobs end. */
  function rig(options: { concurrency: number; households: string[]; now?: () => number; maxWait?: number }) {
    const categorization = memoryStore("categorization");
    const insights = memoryStore("insights");
    const transactions = memoryStore("transactions");
    let open = (): void => undefined;
    let gate = Promise.resolve();
    const started: string[] = [];
    const handler = (job: typeof created, tag: string) =>
      defineJobHandler({
        job,
        run: async (j) => {
          started.push(`${j.householdId}/${tag}`);
          await gate;
        },
      });
    const worker = createWorker({
      queues: [
        { store: categorization, handlers: [handler(created, "category")] },
        { store: insights, handlers: [handler(insight, "insight")] },
        { store: transactions, handlers: [handler(handOff, "hand-off")] },
      ],
      households: async () => options.households,
      concurrency: options.concurrency,
      ...(options.now ? { now: options.now } : {}),
      ...(options.maxWait !== undefined ? { backgroundMaxWaitMs: options.maxWait } : {}),
    });
    const pass = async (): Promise<string[]> => {
      gate = new Promise<void>((r) => (open = r));
      const before = started.length;
      await worker.tick();
      const got = started.slice(before);
      open();
      await worker.idle();
      return got;
    };
    return { categorization, insights, transactions, worker, pass, started };
  }

  it("ARC-04@poc FR 5: a background job runs under a continuous foreground load once it has waited the maximum, one per interval", async () => {
    let clock = 1_000;
    const { categorization, transactions, pass } = rig({
      concurrency: 1,
      households: ["h1"],
      now: () => clock,
      maxWait: 30_000,
    });
    for (let i = 0; i < 3; i++) await put(categorization, "h1", created.name, i);
    for (let i = 0; i < 10; i++) await put(transactions, "h1", handOff.name, i);
    // Below the bound the foreground keeps every slot.
    expect(await pass()).toEqual(["h1/hand-off"]);
    clock += 29_999;
    expect(await pass()).toEqual(["h1/hand-off"]);
    // At the bound the background job takes the slot ahead of the foreground job...
    clock += 1;
    expect(await pass()).toEqual(["h1/category"]);
    // ...once: the foreground is not starved, and the next background job waits for the next interval.
    expect(await pass()).toEqual(["h1/hand-off"]);
    expect(await pass()).toEqual(["h1/hand-off"]);
    clock += 30_000;
    expect(await pass()).toEqual(["h1/category"]);
  });

  it("ARC-04@poc FR 5: the aged turn starts one background job and the foreground jobs take the other slots of the same pass", async () => {
    let clock = 0;
    const { categorization, transactions, pass } = rig({
      concurrency: 2,
      households: ["h1"],
      now: () => clock,
      maxWait: 10,
    });
    for (let i = 0; i < 2; i++) await put(transactions, "h1", handOff.name, i);
    expect(await pass()).toEqual(["h1/hand-off", "h1/hand-off"]); // the background tier is blocked since 0
    for (let i = 0; i < 4; i++) await put(categorization, "h1", created.name, i);
    for (let i = 2; i < 6; i++) await put(transactions, "h1", handOff.name, i);
    clock = 10;
    expect(await pass()).toEqual(["h1/category", "h1/hand-off"]);
  });

  it("ARC-04@poc FR 5: a background tier that was never blocked is not aged (no foreground job waits for it)", async () => {
    let clock = 0;
    const { categorization, transactions, pass } = rig({
      concurrency: 2,
      households: ["h1"],
      now: () => clock,
      maxWait: 10,
    });
    for (let i = 0; i < 4; i++) await put(transactions, "h1", handOff.name, i);
    await put(categorization, "h1", created.name, 1);
    clock = 1_000_000;
    expect(await pass()).toEqual(["h1/hand-off", "h1/hand-off"]);
  });

  it("ARC-02@poc FR 2 / ARC-04@poc FR 5: the aged turn keeps the kill switch of the background module", async () => {
    let clock = 0;
    const categorization = memoryStore("categorization");
    const transactions = memoryStore("transactions");
    await put(categorization, "h1", created.name, 1);
    for (let i = 0; i < 4; i++) await put(transactions, "h1", handOff.name, i);
    const seen: string[] = [];
    let open = (): void => undefined;
    const gate = new Promise<void>((r) => (open = r));
    const worker = createWorker({
      queues: [
        {
          store: categorization,
          handlers: [defineJobHandler({ job: created, run: async () => void seen.push("c") })],
        },
        {
          store: transactions,
          handlers: [defineJobHandler({ job: handOff, run: async () => void (seen.push("t"), await gate) })],
        },
      ],
      households: async () => ["h1"],
      moduleAvailable: async (m) => m !== "categorization",
      concurrency: 1,
      now: () => clock,
      backgroundMaxWaitMs: 1,
    });
    await worker.tick();
    clock = 10_000;
    open();
    await worker.idle();
    await worker.tick();
    await worker.idle();
    expect(seen.includes("c")).toBe(false);
    expect([...categorization.jobs.values()].every((j) => j.state === "queued")).toBe(true);
  });

  it("ARC-04@poc FR 5: two modules with background backlogs alternate inside the background tier", async () => {
    const { categorization, insights, pass } = rig({ concurrency: 1, households: ["h1"] });
    for (let i = 0; i < 3; i++) {
      await put(categorization, "h1", created.name, i);
      await put(insights, "h1", insight.name, i);
    }
    const order: string[] = [];
    for (let i = 0; i < 6; i++) order.push(...(await pass()));
    expect(order).toEqual([
      "h1/category",
      "h1/insight",
      "h1/category",
      "h1/insight",
      "h1/category",
      "h1/insight",
    ]);
  });

  it("ARC-04@poc FR 5: the space turn of the background tier is its own — a foreground job of a space does not move it", async () => {
    const { categorization, transactions, pass } = rig({ concurrency: 1, households: ["h1", "h2"] });
    for (let i = 0; i < 2; i++) {
      await put(categorization, "h1", created.name, i);
      await put(categorization, "h2", created.name, i);
    }
    await put(transactions, "h1", handOff.name, 1);
    expect(await pass()).toEqual(["h1/hand-off"]);
    // With one turn shared by the tiers the background would start at h2 (the space after the hand-off's h1).
    expect(await pass()).toEqual(["h1/category"]);
    expect(await pass()).toEqual(["h2/category"]);
  });
});

describe("ARC-04@poc FR 5 / #1191 (security review): the background tier keeps the kill switch and serves every space's foreground first", () => {
  const created = defineJob({
    name: "categorization.transaction-created",
    schema: z.object({ n: z.number().int() }),
    background: true,
  });
  const handOff = defineJob({ name: "transactions.hand-off", schema: z.object({ n: z.number().int() }) });
  const put = (store: ReturnType<typeof memoryStore>, householdId: string, name: string, n: number) =>
    store.enqueue(householdId, { name, key: String(n), payload: { n }, heavy: false, traceparent: null });

  it("ARC-02@poc FR 2: a module switched off takes none of its background jobs", async () => {
    const categorization = memoryStore("categorization");
    for (let i = 0; i < 3; i++) await put(categorization, "h1", created.name, i);
    const seen: number[] = [];
    const worker = createWorker({
      queues: [
        {
          store: categorization,
          handlers: [defineJobHandler({ job: created, run: async (j) => void seen.push(j.payload.n) })],
        },
      ],
      households: async () => ["h1"],
      moduleAvailable: async (module) => module !== "categorization",
    });
    expect(await worker.tick()).toBe(0);
    await worker.idle();
    expect(seen).toEqual([]);
    expect([...categorization.jobs.values()].every((j) => j.state === "queued")).toBe(true);
  });

  it("ARC-04@poc FR 5: a foreground job of a later space takes the slot before the background backlog of an earlier space", async () => {
    const categorization = memoryStore("categorization");
    const transactions = memoryStore("transactions");
    for (let i = 0; i < 5; i++) await put(categorization, "h1", created.name, i);
    await put(transactions, "h2", handOff.name, 1);
    let open = (): void => undefined;
    const gate = new Promise<void>((r) => (open = r));
    const started: string[] = [];
    const worker = createWorker({
      queues: [
        {
          store: categorization,
          handlers: [
            defineJobHandler({
              job: created,
              run: async (j) => {
                started.push(`${j.householdId}/background`);
                await gate;
              },
            }),
          ],
        },
        {
          store: transactions,
          handlers: [
            defineJobHandler({
              job: handOff,
              run: async (j) => {
                started.push(`${j.householdId}/hand-off`);
                await gate;
              },
            }),
          ],
        },
      ],
      households: async () => ["h1", "h2"],
      concurrency: 1,
    });
    await worker.tick();
    expect(started).toEqual(["h2/hand-off"]);
    open();
    await worker.idle();
  });
});

describe("ARC-04@poc FR 4 / #1158: a job waiting for a precondition is deferred, not failed", () => {
  const enqueueOne = (store: JobStore) =>
    store.enqueue("h1", { name: sum.name, key: "a", payload: { n: 1 }, heavy: false, traceparent: null });
  const run = async (store: ReturnType<typeof memoryStore>, handler: ReturnType<typeof defineJobHandler>) => {
    await enqueueOne(store);
    const worker = createWorker({
      queues: [{ store, handlers: [handler] }],
      households: async () => ["h1"],
    });
    await worker.tick();
    await worker.idle();
    return store.jobs.get("h1/reports.sum/a")!;
  };

  it("ARC-04@poc FR 4: a deferral puts the job back with a fixed delay and gives the attempt back, however often it repeats", async () => {
    const store = memoryStore("reports");
    let waits = 0;
    const handler = defineJobHandler({
      job: sum,
      run: async () => {
        waits += 1;
        if (waits <= MAX_ATTEMPTS + 3) throw new JobDeferred();
      },
    });
    await enqueueOne(store);
    const worker = createWorker({ queues: [{ store, handlers: [handler] }], households: async () => ["h1"] });
    for (let i = 0; i < MAX_ATTEMPTS + 4; i++) {
      await worker.tick();
      await worker.idle();
    }
    const job = store.jobs.get("h1/reports.sum/a")!;
    expect(waits).toBe(MAX_ATTEMPTS + 4);
    expect(job.state).toBe("done");
    expect(job.attempts).toBe(1);
    const defers = store.calls.filter((c) => c.op === "defer");
    expect(defers).toHaveLength(MAX_ATTEMPTS + 3);
    expect(new Set(defers.map((c) => c.delayMs))).toEqual(new Set([DEFER_DELAY_MS]));
    expect(store.calls.some((c) => c.op === "fail")).toBe(false);
  });

  it("ARC-04@poc FR 4: the delay is the handler's own or the worker's override, and the bound is the handler's or the default", async () => {
    const own = await (async () => {
      const store = memoryStore("reports");
      await run(
        store,
        defineJobHandler({
          job: sum,
          run: async () => {
            throw new JobDeferred({ delayMs: 1234, maxWaitMs: 99 });
          },
        }),
      );
      return store.calls[0];
    })();
    expect(own).toEqual({ op: "defer", delayMs: 1234, maxWaitMs: 99 });
    const store = memoryStore("reports");
    const handler = defineJobHandler({
      job: sum,
      run: async () => {
        throw new JobDeferred();
      },
    });
    await enqueueOne(store);
    const worker = createWorker({
      queues: [{ store, handlers: [handler] }],
      households: async () => ["h1"],
      deferDelayMs: 0,
    });
    await worker.tick();
    await worker.idle();
    expect(store.calls).toEqual([{ op: "defer", delayMs: 0, maxWaitMs: DEFER_MAX_WAIT_MS }]);
    expect(() => new JobDeferred({ delayMs: -1 })).toThrow(RangeError);
    expect(() => new JobDeferred({ maxWaitMs: -1 })).toThrow(RangeError);
  });

  it("ARC-04@poc FR 4: past the time bound the deferral fails the job with the backoff and the attempt it used", async () => {
    const store = memoryStore("reports", "expired");
    const job = await run(
      store,
      defineJobHandler({
        job: sum,
        run: async () => {
          throw new JobDeferred();
        },
      }),
    );
    expect(store.calls.map((c) => c.op)).toEqual(["defer", "fail"]);
    expect(store.calls[1]!.delayMs).toBe(retryDelayMs(1));
    expect(job.state).toBe("queued");
    expect(job.attempts).toBe(1);
  });

  it("ARC-04@poc FR 4: a job that lost its lease while deferring, or whose deferral cannot be stored, is not failed", async () => {
    for (const outcome of ["lost", "throw"] as const) {
      const store = memoryStore("reports", outcome);
      await run(
        store,
        defineJobHandler({
          job: sum,
          run: async () => {
            throw new JobDeferred();
          },
        }),
      );
      expect(store.calls.map((c) => c.op)).toEqual(["defer"]);
    }
  });

  it("ARC-04@poc FR 4: a real failure still uses the backoff and the attempt, and a dead job is not deferred", async () => {
    const store = memoryStore("reports");
    const job = await run(
      store,
      defineJobHandler({
        job: sum,
        run: async () => {
          throw new Error("boom");
        },
      }),
    );
    expect(store.calls).toEqual([{ op: "fail", delayMs: retryDelayMs(1) }]);
    expect(job.state).toBe("queued");
    expect(job.attempts).toBe(1);
  });
});

describe("ARC-04: with `pendingWork` the sweep of all spaces runs beside the passes and never holds a busy space back", () => {
  const job = (key: string) => ({ name: sum.name, key, payload: { n: 1 }, heavy: false, traceparent: null });

  /** A memory store that answers `pendingWork` from its jobs; `gate` holds the question about a space open. */
  function setup(
    spaces: string[],
    options: {
      concurrency?: number;
      sweepMs?: number;
      pollMs?: number;
      gate?: (householdId: string) => Promise<void> | undefined;
    } = {},
  ) {
    const store = memoryStore("reports");
    const asked: string[] = []; // claim and pendingEvents
    const scouted: string[] = [];
    const overlap = { now: 0, max: 0 };
    const events = new Map<string, number>();
    const claim = store.claim.bind(store);
    store.claim = async (h, r) => (asked.push(h), claim(h, r));
    store.pendingEvents = async (h) => {
      asked.push(h);
      return events.has(h)
        ? [{ id: `e-${h}`, name: "reports.done", version: 1, payload: { n: 1 }, traceparent: null }]
        : [];
    };
    store.markDispatched = async (h) => void events.delete(h);
    store.pendingWork = async (h) => {
      scouted.push(h);
      overlap.max = Math.max(overlap.max, ++overlap.now);
      try {
        await options.gate?.(h);
        return {
          events: events.has(h),
          jobs: [...store.jobs.values()].some((j) => j.householdId === h && j.state === "queued"),
        };
      } finally {
        overlap.now -= 1;
      }
    };
    let wake: ((h: string | null) => void) | undefined;
    const households = { calls: 0 };
    const worker = createWorker({
      queues: [{ store, handlers: [defineJobHandler({ job: sum, run: async () => undefined })] }],
      subscriptions: [{ event: { name: "reports.done", version: 1 }, consumer: "reports", job: sum }],
      households: async () => (households.calls++, spaces),
      wakeups: { subscribe: (l) => ((wake = l), () => undefined) },
      concurrency: options.concurrency ?? 4,
      sweepMs: options.sweepMs ?? 60_000,
      pollMs: options.pollMs ?? 60_000,
    });
    const done = () => [...store.jobs.values()].filter((j) => j.state === "done").length;
    return {
      store,
      asked,
      scouted,
      overlap,
      events,
      households,
      worker,
      done,
      wake: (h: string | null) => wake?.(h),
    };
  }

  function gate(): { wait: Promise<void>; open: () => void } {
    let open!: () => void;
    const wait = new Promise<void>((r) => (open = r));
    return { wait, open };
  }

  const pause = (ms = 50) => new Promise((r) => setTimeout(r, ms));

  it("ARC-04@accounts FR 5: a sweep blocked on an idle space does not stop a busy space's backlog; the idle space is not asked for events or jobs", async () => {
    const blocked = gate();
    const t = setup(["idle", "busy"], {
      concurrency: 2,
      gate: (h) => (h === "idle" ? blocked.wait : undefined),
    });
    t.worker.start();
    try {
      await pause();
      expect(t.scouted).toEqual(["idle"]);
      for (let i = 0; i < 12; i++) await t.store.enqueue("busy", job(`n${i}`));
      t.wake("busy");
      await expect.poll(t.done, { timeout: 1_000, interval: 10 }).toBe(12);
      expect(t.scouted).toEqual(["idle"]); // the sweep is still blocked
      expect(t.asked).not.toContain("idle");
    } finally {
      blocked.open();
      await t.worker.stop();
    }
  });

  it("ARC-04@poc FR 2: a due job with no wake-up is found by the sweep, which claims nothing itself, and is run; an idle space is not asked", async () => {
    const t = setup(["h1", "h2"]);
    await t.store.enqueue("h2", job("late"));
    await t.worker.tick();
    await expect.poll(() => t.scouted.length, { timeout: 1_000 }).toBe(2);
    await pause(10);
    expect(t.asked).toEqual([]);
    expect(t.store.jobs.get("h2/reports.sum/late")!.state).toBe("queued");
    await t.worker.tick();
    await t.worker.idle();
    expect(t.store.jobs.get("h2/reports.sum/late")!.state).toBe("done");
    expect(new Set(t.asked)).toEqual(new Set(["h2"]));
    await t.worker.stop();
  });

  it("ARC-04@poc FR 2: an event with no wake-up is found by the sweep and handed over to its consumer", async () => {
    const t = setup(["h1", "h2"]);
    t.events.set("h2", 1);
    t.worker.start();
    try {
      await expect
        .poll(() => t.store.jobs.get("h2/reports.sum/e-h2")?.state, { timeout: 1_000, interval: 10 })
        .toBe("done");
      expect(t.events.size).toBe(0);
      expect(t.asked).not.toContain("h1");
    } finally {
      await t.worker.stop();
    }
  });

  it("ARC-04@poc FR 2: a lost connection during a sweep gives one more sweep after it, never two at once and no busy loop", async () => {
    const blocked = gate();
    let first = true;
    const t = setup(["h1", "h2"], {
      pollMs: 20_000,
      gate: () => {
        if (!first) return undefined;
        first = false;
        return blocked.wait;
      },
    });
    t.worker.start();
    try {
      await pause();
      t.wake(null);
      t.wake(null);
      await pause(100);
      expect(t.scouted).toEqual(["h1"]);
      expect(t.households.calls).toBeLessThan(6); // no pass after pass while the sweep runs
      blocked.open();
      await expect.poll(() => t.scouted.length, { timeout: 1_000 }).toBe(4);
      await pause();
      expect(t.scouted).toEqual(["h1", "h2", "h1", "h2"]);
      expect(t.overlap.max).toBe(1);
    } finally {
      await t.worker.stop();
    }
  });

  it("ARC-04@poc FR 2: the next sweep starts sweepMs after the last one started", async () => {
    const t = setup(["h1"], { sweepMs: 30 });
    await t.worker.tick();
    await pause(5);
    await t.worker.tick();
    expect(t.scouted).toEqual(["h1"]);
    await pause(40);
    await t.worker.tick();
    await expect.poll(() => t.scouted.length, { timeout: 1_000 }).toBe(2);
    await t.worker.stop();
  });

  it("ARC-04@accounts FR 5: a step of the sweep that fails does not stop the others, and its log carries no space", async () => {
    const t = setup(["household-one", "household-two"], {
      gate: (h) => (h === "household-one" ? Promise.reject(new StoreUnavailableError(`no ${h}`)) : undefined),
    });
    await t.store.enqueue("household-two", job("a"));
    t.worker.start();
    try {
      await expect.poll(t.done, { timeout: 1_000, interval: 10 }).toBe(1);
    } finally {
      await t.worker.stop();
    }
    const failed = telemetry.memory.logRecords().filter((r) => r.body === "worker.space_failed");
    expect(failed.map((r) => r.attributes)).toEqual([
      { "ws.module": "reports", "error.type": "StoreUnavailableError" },
    ]);
    expect(telemetry.memory.logRecords().filter((r) => r.body === "worker.pass_failed")).toEqual([]);
    expect(await exportedText(telemetry)).not.toContain("household-");
  });

  it("ARC-04@accounts FR 5: a sweep whose every step fails is logged once as a failed pass", async () => {
    const t = setup(["household-one", "household-two"], {
      gate: () => Promise.reject(new StoreUnavailableError("database away")),
    });
    await t.worker.tick();
    await pause();
    expect(telemetry.memory.logRecords().filter((r) => r.body === "worker.space_failed")).toHaveLength(2);
    expect(
      telemetry.memory
        .logRecords()
        .filter((r) => r.body === "worker.pass_failed")
        .map((r) => r.attributes),
    ).toEqual([{ "error.type": "StoreUnavailableError" }]);
    await t.worker.stop();
  });

  it("ARC-04@poc FR 2: stop() during a sweep waits for the question in progress and asks nothing more", async () => {
    const blocked = gate();
    const t = setup(["h1", "h2", "h3"], { gate: () => blocked.wait });
    await t.worker.tick();
    let stopped = false;
    const stopping = t.worker.stop().then(() => void (stopped = true));
    await pause(20);
    expect(stopped).toBe(false);
    blocked.open();
    await stopping;
    await pause(20);
    expect(t.scouted).toEqual(["h1"]);
  });
});

describe("ARC-04: a started worker on an installation with no spaces waits pollMs between passes", () => {
  const job = (key: string) => ({ name: sum.name, key, payload: { n: 1 }, heavy: false, traceparent: null });
  const pause = (ms = 50) => new Promise((r) => setTimeout(r, ms));

  /** `read` holds the answer of one reading of the spaces list: it answers what the list was when the reading began. */
  function setup(options: { wakeups: boolean; pendingWork: boolean; pollMs?: number }) {
    const store = memoryStore("reports");
    if (options.pendingWork)
      store.pendingWork = async (h) => ({
        events: false,
        jobs: [...store.jobs.values()].some((j) => j.householdId === h && j.state === "queued"),
      });
    const spaces: string[] = [];
    const households = { calls: 0, read: undefined as Promise<void> | undefined };
    let wake: ((h: string | null) => void) | undefined;
    const worker = createWorker({
      queues: [{ store, handlers: [defineJobHandler({ job: sum, run: async () => undefined })] }],
      households: async () => {
        households.calls++;
        const listed = [...spaces];
        await households.read;
        return listed;
      },
      ...(options.wakeups ? { wakeups: { subscribe: (l) => ((wake = l), () => undefined) } } : {}),
      sweepMs: 60_000,
      pollMs: options.pollMs ?? 60_000,
    });
    const state = (id: string) => store.jobs.get(id)?.state;
    return { store, spaces, households, worker, state, wake: (h: string | null) => wake?.(h) };
  }

  const kinds = [
    { name: "with wake-ups and pendingWork", wakeups: true, pendingWork: true },
    { name: "with wake-ups, without pendingWork", wakeups: true, pendingWork: false },
    { name: "without wake-ups", wakeups: false, pendingWork: false },
  ];

  for (const kind of kinds)
    it(`ARC-04@poc FR 2: an empty list is read once per pollMs, ${kind.name}`, async () => {
      const t = setup(kind);
      t.worker.start();
      try {
        await pause();
        expect(t.households.calls).toBe(1);
      } finally {
        await t.worker.stop();
      }
    });

  it("ARC-04@poc FR 2: a wake-up with an empty list gives one more reading, not one pass after another", async () => {
    const t = setup({ wakeups: true, pendingWork: true });
    t.worker.start();
    try {
      await pause();
      t.wake("h1");
      await pause();
      t.wake(null);
      await pause();
      expect(t.households.calls).toBe(3);
    } finally {
      await t.worker.stop();
    }
  });

  for (const kind of kinds)
    it(`ARC-04@poc FR 2: the first space with no wake-up is found after pollMs, not after sweepMs, ${kind.name}`, async () => {
      const t = setup({ ...kind, pollMs: 10 });
      t.worker.start();
      try {
        await pause();
        await t.store.enqueue("h1", job("first"));
        t.spaces.push("h1");
        await expect
          .poll(() => t.state("h1/reports.sum/first"), { timeout: 1_000, interval: 10 })
          .toBe("done");
      } finally {
        await t.worker.stop();
      }
    });

  for (const woken of ["h1", null])
    it(`ARC-04@poc FR 2: a ${woken === null ? "sweep request" : "wake-up"} that arrives while the empty list is being read is not lost`, async () => {
      const t = setup({ wakeups: true, pendingWork: true });
      let open!: () => void;
      t.households.read = new Promise<void>((r) => (open = r));
      t.worker.start();
      try {
        await pause();
        await t.store.enqueue("h1", job("first"));
        t.spaces.push("h1");
        t.wake(woken);
        t.households.read = undefined;
        open();
        await expect
          .poll(() => t.state("h1/reports.sum/first"), { timeout: 1_000, interval: 10 })
          .toBe("done");
      } finally {
        await t.worker.stop();
      }
    });
});

describe("ARC-04 (security review #2513): the sweep beside the passes keeps the kill switch, and a failed pass waits", () => {
  const pause = (ms = 50) => new Promise((r) => setTimeout(r, ms));
  const row = (key: string) => ({ name: sum.name, key, payload: { n: 1 }, heavy: false, traceparent: null });

  it("CICD-06 / ARC-04@poc FR 2: the sweep names a killed module's due jobs, no pass takes them, and the worker does not spin", async () => {
    const store = memoryStore("reports");
    let claims = 0;
    let lists = 0;
    let scouted = 0;
    const claim = store.claim.bind(store);
    store.claim = async (h, r) => (claims++, claim(h, r));
    store.pendingWork = async (h) => (
      scouted++,
      {
        events: false,
        jobs: [...store.jobs.values()].some((j) => j.householdId === h && j.state === "queued"),
      }
    );
    for (const h of ["h1", "h2", "h3"]) await store.enqueue(h, row("a"));
    const worker = createWorker({
      queues: [{ store, handlers: [defineJobHandler({ job: sum, run: async () => undefined })] }],
      households: async () => (lists++, ["h1", "h2", "h3"]),
      wakeups: { subscribe: () => () => undefined },
      moduleAvailable: async () => false,
      sweepMs: 60_000,
      pollMs: 60_000,
    });
    worker.start();
    try {
      await pause(150);
      expect(scouted).toBe(3);
      expect(claims).toBe(0);
      expect([...store.jobs.values()].map((j) => [j.state, j.attempts])).toEqual([
        ["queued", 0],
        ["queued", 0],
        ["queued", 0],
      ]);
      expect(lists).toBeLessThanOrEqual(5); // the first pass and at most one per space found
    } finally {
      await worker.stop();
    }
  });

  it("ARC-04@poc FR 2: with the database away a failed pass is repeated after pollMs, not at once", async () => {
    let lists = 0;
    const worker = createWorker({
      queues: [{ store: memoryStore("reports"), handlers: [] }],
      households: async () => {
        lists++;
        throw new Error("database away");
      },
      wakeups: { subscribe: () => () => undefined },
      pollMs: 60_000,
    });
    worker.start();
    try {
      await pause(100);
      expect(lists).toBe(1);
    } finally {
      await worker.stop();
    }
  });
});

describe("ARC-04: a sweep over several modules", () => {
  it("ARC-04@poc FR 2: the sweep names the module that has the job; the pass asks no other module", async () => {
    const asked: string[] = [];
    const stores = ["aaa", "bbb", "ccc"].map((module) => {
      const store = memoryStore(module);
      const claim = store.claim.bind(store);
      store.claim = async (h, r) => (asked.push(module), claim(h, r));
      store.pendingWork = async () => ({
        events: false,
        jobs: [...store.jobs.values()].some((j) => j.state === "queued"),
      });
      return store;
    });
    const jobOf = (module: string) => defineJob({ name: `${module}.sum`, schema: z.object({}) });
    await stores[1]!.enqueue("h1", {
      name: "bbb.sum",
      key: "k",
      payload: {},
      heavy: false,
      traceparent: null,
    });
    const worker = createWorker({
      queues: stores.map((store) => ({
        store,
        handlers: [defineJobHandler({ job: jobOf(store.module), run: async () => undefined })],
      })),
      households: async () => ["h1"],
      wakeups: { subscribe: () => () => undefined },
      sweepMs: 60_000,
      pollMs: 60_000,
    });
    worker.start();
    await expect.poll(() => stores[1]!.jobs.get("h1/bbb.sum/k")!.state, { timeout: 1_000 }).toBe("done");
    await worker.stop();
    expect(new Set(asked)).toEqual(new Set(["bbb"]));
  });
});
