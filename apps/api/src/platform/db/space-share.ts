import { DatabaseBusyError } from "./connection-budget.ts";

/**
 * #494: the share of one module pool that one space's transactions may hold at once. A module's pool (3 connections
 * by default) serves every space; a transaction that waits — for an account's money lock (up to `LOCK_WAIT`, 5 s) or
 * for anything else — holds its connection while it waits. Without a share, one space's requests on one locked account
 * could take every connection and the other spaces would wait behind them.
 *
 * A space's transaction takes a place here *before* it takes a connection: with all `size` places of the space taken,
 * it waits in this process (FIFO, per space) and holds nothing. So at least `pool - size` connections of the pool stay
 * free of the space, and the space's own requests still all run, one after the other, within the connection timeout.
 * One exception: a transaction of the same space and module nested in one that holds a place reuses that place
 * (`ModuleDatabase`), yet takes a second pool connection; under nesting the space can hold more than `size`
 * connections of the pool.
 */
export class SpaceShare {
  /** Most transactions of one space that hold (or wait for) a connection of the pool at once. */
  readonly size: number;
  private readonly timeoutMillis: number;
  private readonly spaces = new Map<string, { held: number; queue: Array<() => void> }>();

  constructor(size: number, timeoutMillis: number) {
    if (!Number.isInteger(size) || size < 1) throw new Error("A space's share of a pool must be at least 1");
    this.size = size;
    this.timeoutMillis = timeoutMillis;
  }

  /**
   * A place of the space; resolves with its release (idempotent). After `timeoutMillis` without a place the wait ends
   * with `DatabaseBusyError` (503, as a wait for a pool connection does) and leaves the queue.
   */
  acquire(householdId: string): Promise<() => void> {
    const space = this.spaces.get(householdId) ?? { held: 0, queue: [] };
    this.spaces.set(householdId, space);
    if (space.held < this.size) {
      space.held += 1;
      return Promise.resolve(this.releaseOf(householdId, space));
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        clearTimeout(timer);
        // The place passes straight from the releasing transaction to this one: `held` stays the same.
        resolve(this.releaseOf(householdId, space));
      };
      const timer = setTimeout(() => {
        const at = space.queue.indexOf(grant);
        if (at >= 0) space.queue.splice(at, 1);
        reject(new DatabaseBusyError());
      }, this.timeoutMillis);
      space.queue.push(grant);
    });
  }

  /** The space's places held now (tests and diagnostics). */
  held(householdId: string): number {
    return this.spaces.get(householdId)?.held ?? 0;
  }

  /** The space's transactions waiting for a place now (tests and diagnostics). */
  waiting(householdId: string): number {
    return this.spaces.get(householdId)?.queue.length ?? 0;
  }

  private releaseOf(householdId: string, space: { held: number; queue: Array<() => void> }): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = space.queue.shift();
      if (next) return next();
      space.held -= 1;
      // A space with nothing held and nobody waiting leaves the map (no growth with the number of spaces).
      if (space.held === 0) this.spaces.delete(householdId);
    };
  }
}

/**
 * Default share of a pool of `poolMax` connections: all but one, so one connection always stays for the other spaces;
 * a pool of one connection gives its one place (nothing can stay free). `configured` (`WS_DB_SPACE_SHARE`) is capped
 * at the pool's size.
 */
export function spaceShareSize(poolMax: number, configured?: number): number {
  const max = Math.max(1, poolMax);
  return Math.min(max, Math.max(1, configured ?? max - 1));
}
