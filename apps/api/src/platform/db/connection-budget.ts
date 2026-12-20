import pg from "pg";

/**
 * Default most PostgreSQL connections the module pools of one process may hold together, per process role. The budget
 * is per process: one deploy or e2e stack runs an api, a worker and a scheduler (more api instances when scaled), so
 * the defaults are sized for the sum, see `connectionsOfStack`.
 */
export const DEFAULT_CONNECTION_BUDGET_BY_ROLE = { api: 20, worker: 16, scheduler: 4 } as const;
/** Default budget of a process whose role is not known (the api's). */
export const DEFAULT_CONNECTION_BUDGET = DEFAULT_CONNECTION_BUDGET_BY_ROLE.api;
/**
 * #1281: the most connections of the budget one worker job holds at once — its own transaction (the handler and the
 * job's `done` share it), the transaction it opens in another module (a categorization job asks the categories module),
 * and a transaction of that module nested in it (`ensureTree`). Every one of them waits for a slot while it holds the
 * ones it has: with fewer than `concurrency × JOB_CONNECTIONS` slots (and one for the next pass's dispatch) the jobs
 * wait for each other until the connection timeout (10 s, `DatabaseBusyError`) and retry after a back-off that doubles
 * from 10 s — a space's categories then came minutes late.
 */
export const JOB_CONNECTIONS = 3;
/** Connections a process holds on top of its budget: the binding pool, the readiness probe, the queue listener. */
export const CONNECTIONS_OUTSIDE_BUDGET = 2 + 1 + 1;
/** PostgreSQL's default `max_connections`; a cluster configured otherwise changes the sizing, not this constant. */
export const POSTGRES_MAX_CONNECTIONS = 100;
/** Connections the migration run and an operator's psql need at the same time. */
export const MIGRATION_AND_OPERATOR_CONNECTIONS = 4;

/** All connections one stack of `apiInstances` api processes plus one worker and one scheduler holds at most. */
export function connectionsOfStack(apiInstances = 1): number {
  const { api, worker, scheduler } = DEFAULT_CONNECTION_BUDGET_BY_ROLE;
  return (
    apiInstances * (api + CONNECTIONS_OUTSIDE_BUDGET) +
    (worker + CONNECTIONS_OUTSIDE_BUDGET) +
    (scheduler + CONNECTIONS_OUTSIDE_BUDGET)
  );
}

/** The rejections of acquiring a connection that mean "none became free in time" (pg-pool's timers and the budget's). */
const ACQUIRE_TIMEOUTS = [
  "timeout exceeded when trying to connect",
  "timeout exceeded when waiting for a database connection slot",
  "Connection terminated due to connection timeout",
];

/**
 * `pool.connect()` where a timeout of the acquisition becomes `DatabaseBusyError`. Only the acquisition is wrapped: an
 * error of a query run on the connection afterwards is never tagged, whatever its text.
 */
export async function acquireConnection(pool: {
  connect: () => Promise<pg.PoolClient>;
}): Promise<pg.PoolClient> {
  try {
    return await pool.connect();
  } catch (error) {
    if (error instanceof Error && ACQUIRE_TIMEOUTS.some((m) => error.message.includes(m)))
      throw new DatabaseBusyError();
    throw error;
  }
}

/** No database connection became free in time: an overload, answered 503 with Retry-After (not 500). */
export class DatabaseBusyError extends Error {
  constructor() {
    super("No database connection became free in time");
    this.name = "DatabaseBusyError";
  }
}
/** Default time a request waits for a free connection before it fails (ms). */
export const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;
/** The binding pool (`ws_context`) is sized apart and never takes a module's slot. */
export const CONTEXT_POOL_SIZE = 2;

/** A pool whose idle connections the budget may close to make room for another module's connection. */
interface Evictable {
  readonly idleCount: number;
  evictOneIdle(): void;
}

interface Waiter {
  grant: () => void;
  fail: (error: Error) => void;
}

/**
 * One cap on the connections the process holds open for all module pools (ARC-01 FR 3: every module keeps its own
 * pool and role, so connections cannot be shared; they can only be counted). A pool opens a connection only after it
 * takes a slot here. With no free slot the request waits (FIFO) and the budget closes an idle connection of another
 * module's pool to free one; a wait ends with an error only after `connectionTimeoutMillis` of the pool.
 */
export class ConnectionBudget {
  readonly capacity: number;
  private used = 0;
  /** Idle connections already told to close whose slots have not come back yet. */
  private closing = 0;
  /** Idle connections closed so far to give their slot to a waiting request (ADR-0017, «Що виміряти в хмарі», item 2). */
  private evicted = 0;
  private readonly waiters: Waiter[] = [];
  private readonly pools = new Set<Evictable>();

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1)
      throw new Error("The connection budget must be a positive integer");
    this.capacity = capacity;
  }

  /** Connections holding a slot now (open, or being opened). Never above `capacity`. */
  get open(): number {
    return this.used;
  }

  get waiting(): number {
    return this.waiters.length;
  }

  /** How many idle connections the budget has closed for waiters since the start: the neighbour-eviction counter. */
  get evictions(): number {
    return this.evicted;
  }

  /** Registers a pool as a source of evictable idle connections. */
  register(pool: pg.Pool): void {
    const probe = pool as unknown as { _idle?: unknown; _remove?: unknown };
    // Fail at startup, not in a request, when a pg-pool upgrade changes the internals the eviction relies on.
    if (!Array.isArray(probe._idle) || typeof probe._remove !== "function")
      throw new Error("pg-pool internals changed: the connection budget cannot evict idle connections");
    const internals = pool as unknown as {
      _idle: { client: pg.Client }[];
      _remove: (client: pg.Client) => void;
    };
    this.pools.add({
      get idleCount() {
        return internals._idle.length;
      },
      // The oldest idle connection is first.
      evictOneIdle() {
        const oldest = internals._idle[0];
        if (oldest) internals._remove(oldest.client);
      },
    });
    // A connection coming back while others wait is closed at once when its pool has no use for it.
    pool.on("release", () => {
      if (this.waiters.length > 0) setImmediate(() => this.evictForWaiters());
    });
  }

  /** The `Client` class for a pool: connecting takes a slot, ending gives it back. */
  clientClass(timeoutMs: number): typeof pg.Client {
    const take = this.take.bind(this);
    return class BudgetedClient extends pg.Client {
      private release: (() => void) | undefined;
      private cancel: (() => void) | undefined;
      private ended = false;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      override connect(callback?: any): any {
        const run = async (): Promise<pg.Client> => {
          const slot = take(timeoutMs);
          this.cancel = slot.cancel;
          this.release = slot.release;
          await slot.granted;
          this.cancel = undefined;
          if (this.ended) {
            slot.release();
            throw new Error("The connection was closed before it opened");
          }
          this.once("end", () => slot.release());
          try {
            await super.connect();
          } catch (error) {
            slot.release();
            throw error;
          }
          return this;
        };
        if (!callback) return run();
        run().then(
          () => callback(null, this),
          (error: Error) => callback(error),
        );
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      override end(callback?: any): any {
        this.ended = true;
        this.cancel?.();
        // Never opened: no `end` event will come to give the slot back.
        if (this.cancel) this.release?.();
        return callback ? super.end(callback) : super.end();
      }
    };
  }

  private take(timeoutMs: number): { granted: Promise<void>; release: () => void; cancel: () => void } {
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.used -= 1;
      this.closing = Math.max(0, this.closing - 1);
      this.next();
    };
    let waiter: Waiter | undefined;
    const granted = new Promise<void>((resolve, reject) => {
      if (this.used < this.capacity && this.waiters.length === 0) {
        this.used += 1;
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        this.leave(waiter);
        released = true;
        reject(new Error("timeout exceeded when waiting for a database connection slot"));
      }, timeoutMs);
      timer.unref();
      waiter = {
        grant: () => {
          clearTimeout(timer);
          resolve();
        },
        fail: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      this.waiters.push(waiter);
      this.evictForWaiters();
    });
    return {
      granted,
      release,
      cancel: () => {
        if (!waiter || !this.waiters.includes(waiter)) return;
        this.leave(waiter);
        released = true;
        waiter.fail(new Error("The connection was closed before it opened"));
      },
    };
  }

  private leave(waiter: Waiter | undefined): void {
    const at = waiter ? this.waiters.indexOf(waiter) : -1;
    if (at >= 0) this.waiters.splice(at, 1);
  }

  /** Hands freed slots to the waiters in order. */
  private next(): void {
    while (this.used < this.capacity && this.waiters.length > 0) {
      this.used += 1;
      this.waiters.shift()!.grant();
    }
  }

  /** Closes one idle connection per waiting request that no free slot covers; the slot returns when it ends. */
  private evictForWaiters(): void {
    let missing = this.waiters.length - Math.max(0, this.capacity - this.used) - this.closing;
    if (missing <= 0) return;
    const pools = [...this.pools].sort((a, b) => b.idleCount - a.idleCount);
    for (const pool of pools) {
      while (missing > 0 && pool.idleCount > 0) {
        pool.evictOneIdle();
        this.evicted += 1;
        this.closing += 1;
        missing -= 1;
      }
      if (missing <= 0) return;
    }
  }
}
