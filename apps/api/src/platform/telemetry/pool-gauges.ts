import { metrics, type BatchObservableResult } from "@opentelemetry/api";
import { TELEMETRY_SCOPE } from "./scope.ts";

/** What the process's module pools expose (`ModuleDatabases`); counts only, no SQL, space or role. */
export interface PoolCounters {
  readonly connections: {
    readonly open: number;
    readonly budget: number;
    readonly waiting: number;
    readonly evictions: number;
  };
  poolStats(): readonly {
    readonly module: string;
    readonly max: number;
    readonly open: number;
    readonly idle: number;
    readonly waiting: number;
  }[];
}

/**
 * ARC-10@accounts FR 1, ADR-0017: the connection counters of the module pools as gauges, read at each export — open and
 * waiting connections against the budget, the idle connections closed to make room (evictions), and per module pool
 * the open and waiting ones (`ws.module`). They show in the cloud whether the role-per-module choice holds.
 * Returns the function that stops the readings.
 */
export function registerPoolGauges(source: PoolCounters): () => void {
  const meter = metrics.getMeter(TELEMETRY_SCOPE);
  const open = meter.createObservableGauge("ws.db.connections.open", { unit: "{connection}" });
  const budget = meter.createObservableGauge("ws.db.connections.budget", { unit: "{connection}" });
  const waiting = meter.createObservableGauge("ws.db.connections.waiting", { unit: "{request}" });
  const evictions = meter.createObservableGauge("ws.db.connections.evictions", { unit: "{connection}" });
  const poolOpen = meter.createObservableGauge("ws.db.pool.open", { unit: "{connection}" });
  const poolWaiting = meter.createObservableGauge("ws.db.pool.waiting", { unit: "{request}" });
  const batch = [open, budget, waiting, evictions, poolOpen, poolWaiting];
  const callback = (result: BatchObservableResult): void => {
    const c = source.connections;
    result.observe(open, c.open);
    result.observe(budget, c.budget);
    result.observe(waiting, c.waiting);
    result.observe(evictions, c.evictions);
    for (const pool of source.poolStats()) {
      result.observe(poolOpen, pool.open, { "ws.module": pool.module });
      result.observe(poolWaiting, pool.waiting, { "ws.module": pool.module });
    }
  };
  meter.addBatchObservableCallback(callback, batch);
  return () => meter.removeBatchObservableCallback(callback, batch);
}
