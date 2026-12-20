import { AsyncLocalStorage } from "node:async_hooks";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import pg from "pg";
import { moduleRoleName, schemaName } from "../modules/rules.ts";
import { TELEMETRY_SCOPE } from "../telemetry/scope.ts";
import { databaseErrorAttributes, databaseErrorFields } from "./errors.ts";
import {
  CONTEXT_POOL_SIZE,
  acquireConnection,
  ConnectionBudget,
  DEFAULT_CONNECTION_BUDGET,
  DEFAULT_CONNECTION_TIMEOUT_MS,
} from "./connection-budget.ts";
import { CONTEXT_SCHEMA } from "./isolation.ts";
import { SpaceShare, spaceShareSize } from "./space-share.ts";

/** Query interface handed to a module's adapters inside one transaction. */
export interface ModuleQueryRunner {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<pg.QueryResult<R>>;
}

/**
 * Query interface inside a household transaction (ARC-03 FR 2). Module SQL still filters by
 * `household_id = <householdId>` (the code-side filter); the database policy returns this household's
 * rows only, even when that filter is forgotten.
 */
export interface HouseholdQueryRunner extends ModuleQueryRunner {
  readonly householdId: string;
}

/**
 * Writes the household binding of a module connection (ARC-03; isolation.ts). Its pool logs in as
 * `ws_context`, which may only execute `platform_context.bind`; module roles cannot write a binding.
 */
export class HouseholdBinder {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async bind(pid: number, householdId: string | null): Promise<void> {
    await this.pool.query(`SELECT ${CONTEXT_SCHEMA}.bind($1, $2)`, [pid, householdId]);
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Database access for one module (ARC-01 FR 3, ARC-03 FR 2). The pool logs in as the module's own role
 * `ws_mod_<module>`, which has privileges only on the module's schema and is a member of no other role
 * (migrate.ts checks this). Queries to another module's tables are therefore refused by the database,
 * whatever SQL the module sends. Before each transaction the connection is bound to one household (or to
 * none): customer-data tables show only that household's rows. Time is UTC in every transaction.
 */
export class ModuleDatabase {
  readonly module: string;
  private readonly pool: pg.Pool;
  private readonly binder: HouseholdBinder;
  private readonly role: string;
  private readonly schema: string;
  private readonly backendPid = new WeakMap<pg.PoolClient, number>();
  /** #494: the share of this pool one space may hold at once (`undefined`: no share, e.g. a one-off pool). */
  private readonly share: SpaceShare | undefined;
  /** The space places the current async context holds in this pool and whether each is still in use. */
  private readonly holding = new AsyncLocalStorage<{ readonly householdId: string; open: boolean }>();

  /** `role`: the login role the pool must use — the module's role, or its erasure role (ADR-0013). */
  constructor(
    pool: pg.Pool,
    module: string,
    binder: HouseholdBinder,
    role = moduleRoleName(module),
    share?: SpaceShare,
  ) {
    this.pool = pool;
    this.module = module;
    this.binder = binder;
    this.role = role;
    this.schema = schemaName(module);
    this.share = share;
  }

  /** The space's places in this pool's share held and waited for now (#494; tests and diagnostics). */
  spaceShare(
    householdId: string,
  ): { readonly size: number; readonly held: number; readonly waiting: number } | null {
    if (!this.share) return null;
    return {
      size: this.share.size,
      held: this.share.held(householdId),
      waiting: this.share.waiting(householdId),
    };
  }

  /** A transaction bound to no household: customer-data tables show no rows and accept none. */
  async transaction<T>(work: (db: ModuleQueryRunner) => Promise<T>): Promise<T> {
    return this.run(null, work);
  }

  /**
   * A transaction bound to one household. Module SQL cannot change the binding; the id itself comes from the
   * caller's TypeScript today — tying it to the authenticated session comes with ARC-07 (access-scope).
   */
  async inHousehold<T>(householdId: string, work: (db: HouseholdQueryRunner) => Promise<T>): Promise<T> {
    if (!UUID_RE.test(householdId)) throw new Error("householdId must be a UUID");
    return this.run(householdId, (q) => work({ ...q, householdId }));
  }

  /**
   * Each transaction is a span (ARC-09): the module and, on failure, the SQLSTATE and the names of the
   * constraint, table, column and schema (NFR-10 FR 2) — never the SQL, its parameters or the message.
   */
  private async run<T>(householdId: string | null, work: (db: ModuleQueryRunner) => Promise<T>): Promise<T> {
    const span = trace.getTracer(TELEMETRY_SCOPE).startSpan(`db.transaction ${this.module}`, {
      kind: SpanKind.CLIENT,
      attributes: { "db.system.name": "postgresql", "ws.module": this.module },
    });
    try {
      return await this.inShare(householdId, () => this.runBound(householdId, work));
    } catch (error) {
      const fields = databaseErrorFields(error);
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.setAttributes({
        "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
        ...(fields ? databaseErrorAttributes(fields) : {}),
      });
      throw error;
    } finally {
      span.end();
    }
  }

  /**
   * #494: a space's transaction first takes a place of the space's share of this pool, then a connection. The order
   * matters: a transaction waiting for a place holds no connection, so the space's surplus requests queue here and the
   * pool's other connections stay for other spaces. A transaction of the same space nested in one that already holds a
   * place of this pool (same async context, still open) reuses that place: taking a second one could wait for itself.
   * A wait without a place ends after the connection timeout with `DatabaseBusyError` (503), like a wait for a
   * connection. The place is given back after the connection (`finally`), whatever the outcome.
   */
  private async inShare<T>(householdId: string | null, work: () => Promise<T>): Promise<T> {
    const held = this.holding.getStore();
    if (!this.share || householdId === null || (held?.open === true && held.householdId === householdId))
      return work();
    const release = await this.share.acquire(householdId);
    const place = { householdId, open: true };
    try {
      return await this.holding.run(place, work);
    } finally {
      place.open = false;
      release();
    }
  }

  private async runBound<T>(
    householdId: string | null,
    work: (db: ModuleQueryRunner) => Promise<T>,
  ): Promise<T> {
    const client = await acquireConnection(this.pool);
    let broken: Error | undefined;
    let open = true;
    try {
      const pid = await this.moduleBackendPid(client);
      if (pid === undefined) {
        broken = new Error(`The ${this.module} pool must log in as ${this.role}`);
        throw broken;
      }
      // Bound before any module SQL runs on this connection; the previous binding is replaced.
      await this.binder.bind(pid, householdId).catch((error: Error) => {
        broken = error;
        throw error;
      });
      await client.query("BEGIN");
      // pg_temp last: a temporary object can never shadow a module table (and creating one is not allowed).
      await client.query(`SET LOCAL search_path = ${client.escapeIdentifier(this.schema)}, pg_temp`);
      await client.query(`SET LOCAL TimeZone = 'UTC'`);
      const result = await work({
        query: (text, values) => {
          // A runner kept beyond its transaction would run on a connection that serves someone else.
          if (!open) return Promise.reject(new Error("This transaction has ended"));
          return client.query(text, values as unknown[] | undefined);
        },
      });
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (broken) throw error;
      await client.query("ROLLBACK").catch((rollbackError: Error) => {
        broken = rollbackError;
      });
      throw error;
    } finally {
      open = false;
      if (!broken) {
        // No session state survives into the next transaction on this connection.
        await client.query("DISCARD ALL").catch((discardError: Error) => {
          broken = discardError;
        });
      }
      // A connection whose state is unknown is destroyed, not returned to the pool.
      client.release(broken ?? false);
    }
  }

  /** Each new connection must be logged in as the module's role, not as anything broader. */
  private async moduleBackendPid(client: pg.PoolClient): Promise<number | undefined> {
    const known = this.backendPid.get(client);
    if (known !== undefined) return known;
    const { rows } = await client.query<{ session_user: string; current_user: string; pid: number }>(
      "SELECT session_user, current_user, pg_backend_pid() AS pid",
    );
    if (rows[0]?.session_user !== this.role || rows[0]?.current_user !== this.role) return undefined;
    this.backendPid.set(client, rows[0].pid);
    return rows[0].pid;
  }
}

export interface ModuleDatabasesConfig {
  /** Connection settings of a module's pool: host, database, user = its role, password from secrets. */
  readonly connectionFor: (module: string) => pg.PoolConfig;
  /** Connection settings of the binding pool: user `ws_context`, password from secrets. */
  readonly context: pg.PoolConfig;
  /** Connections per module pool (default 3). */
  readonly poolSize?: number;
  /**
   * #494 (`WS_DB_SPACE_SHARE`): most connections of one module pool one space's transactions hold at once; the space's
   * further transactions wait in the process, without a connection, up to `connectionTimeoutMillis`. Default: the
   * pool's size minus one (at least 1), so one connection of each pool always stays for the other spaces; capped at
   * the pool's size. main.ts passes the role's value (`moduleSpaceShare`: the worker's whole pool).
   */
  readonly spaceShare?: number;
  /**
   * Most connections all module pools together may hold open (default `DEFAULT_CONNECTION_BUDGET`); the binding pool's
   * `CONTEXT_POOL_SIZE` comes on top. A module with no free slot waits for one instead of failing.
   */
  readonly connectionBudget?: number;
  /** How long a request waits for a free connection (ms, default `DEFAULT_CONNECTION_TIMEOUT_MS`). */
  readonly connectionTimeoutMillis?: number;
  /** The login role of each pool (default: the module's role; the erasure script passes `erasureRoleName`). */
  readonly roleFor?: (module: string) => string;
}

/** One small pool per module, created on first use, plus one binding pool. */
export class ModuleDatabases {
  private readonly config: ModuleDatabasesConfig;
  private readonly pools = new Map<string, { pool: pg.Pool; db: ModuleDatabase }>();
  private readonly contextPool: pg.Pool;
  private readonly budget: ConnectionBudget;
  private readonly binder: HouseholdBinder;

  constructor(config: ModuleDatabasesConfig) {
    this.config = config;
    this.budget = new ConnectionBudget(config.connectionBudget ?? DEFAULT_CONNECTION_BUDGET);
    this.contextPool = new pg.Pool({
      max: CONTEXT_POOL_SIZE,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: config.connectionTimeoutMillis ?? DEFAULT_CONNECTION_TIMEOUT_MS,
      ...config.context,
    });
    this.contextPool.on("error", () => undefined);
    this.binder = new HouseholdBinder(this.contextPool);
  }

  for(module: string): ModuleDatabase {
    let entry = this.pools.get(module);
    if (!entry) {
      const timeout = this.config.connectionTimeoutMillis ?? DEFAULT_CONNECTION_TIMEOUT_MS;
      const pool = new pg.Pool({
        max: Math.min(this.config.poolSize ?? 3, this.budget.capacity),
        idleTimeoutMillis: 30_000,
        // A request waits this long for a free connection (here and for a budget slot) instead of failing at once.
        connectionTimeoutMillis: timeout,
        ...this.config.connectionFor(module),
        Client: this.budget.clientClass(
          this.config.connectionFor(module).connectionTimeoutMillis ?? timeout,
        ) as never,
      });
      this.budget.register(pool);
      // A dropped idle connection (database restart) must not crash the process; the next query reconnects.
      pool.on("error", () => undefined);
      const max = pool.options.max ?? 10;
      entry = {
        pool,
        db: new ModuleDatabase(
          pool,
          module,
          this.binder,
          (this.config.roleFor ?? moduleRoleName)(module),
          new SpaceShare(
            spaceShareSize(max, this.config.spaceShare),
            pool.options.connectionTimeoutMillis ?? timeout,
          ),
        ),
      };
      this.pools.set(module, entry);
    }
    return entry.db;
  }

  /** Connections the module pools hold now and the most they may hold. */
  get connections(): {
    readonly open: number;
    readonly budget: number;
    readonly waiting: number;
    readonly evictions: number;
  } {
    return {
      open: this.budget.open,
      budget: this.budget.capacity,
      waiting: this.budget.waiting,
      evictions: this.budget.evictions,
    };
  }

  /**
   * The measurement hook of ADR-0017 («Що виміряти в хмарі»): per module pool its size limit, connections open, idle and
   * requests waiting for a connection of the pool. Counts only: no SQL, no space ids, no role passwords.
   */
  poolStats(): {
    readonly module: string;
    readonly max: number;
    readonly open: number;
    readonly idle: number;
    readonly waiting: number;
  }[] {
    return [...this.pools.entries()]
      .map(([module, { pool }]) => ({
        module,
        max: pool.options.max ?? 10,
        open: pool.totalCount,
        idle: pool.idleCount,
        waiting: pool.waitingCount,
      }))
      .sort((a, b) => a.module.localeCompare(b.module));
  }

  async end(): Promise<void> {
    await Promise.all([...this.pools.values()].map((e) => e.pool.end()));
    this.pools.clear();
    await this.contextPool.end();
  }
}
