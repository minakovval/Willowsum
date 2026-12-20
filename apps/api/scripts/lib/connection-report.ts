import type pg from "pg";

/**
 * The cloud measurement of ADR-0017 («Що виміряти в хмарі», items 1 and 3): how many connections the stack holds, per
 * login role and state, against the database limit. Read from `pg_stat_activity`, counts only: no query text, process
 * ids, addresses or application names ever leave this module.
 */

/** ADR-0017: the owner returns to the question when the stack's peak passes this share of the limit. */
export const RETURN_THRESHOLD = 0.8;

export interface ActivityRow {
  readonly role: string;
  readonly state: string;
  readonly count: number;
}

export interface Sample {
  readonly rows: readonly ActivityRow[];
  /** `max_connections` minus `superuser_reserved_connections`: what the application and its tools may hold. */
  readonly limit: number;
}

export interface ConnectionReport {
  readonly samples: number;
  readonly limit: number;
  /** The most connections of the stack at once, over the samples. */
  readonly peakConnections: number;
  readonly peakShare: number;
  readonly headroom: number;
  /** True when the peak passed `RETURN_THRESHOLD` of the limit: the ADR's trigger to ask the owner again. */
  readonly overThreshold: boolean;
  readonly peakByRole: Readonly<Record<string, number>>;
  /** Peak of «active» connections: queries running, not waiting in a pool (a hint for pool wait, item 4). */
  readonly peakActive: number;
}

const ROLE_RE = /^ws_[a-z]{3}_[a-z0-9_]+$|^ws_context$/;

/** Reads one sample. Rows of other roles (the owner's tools, replication) are counted together as «other». */
export async function sampleConnections(client: pg.ClientBase): Promise<Sample> {
  const { rows } = await client.query<{ role: string | null; state: string | null; count: string }>(
    `SELECT usename AS role, coalesce(state, 'none') AS state, count(*)::text AS count
       FROM pg_stat_activity WHERE backend_type = 'client backend' AND datname = current_database()
      GROUP BY usename, state`,
  );
  const limit = await client.query<{ limit: string }>(
    `SELECT (current_setting('max_connections')::int - current_setting('superuser_reserved_connections')::int)::text AS limit`,
  );
  return {
    rows: rows.map((r) => ({
      role: r.role !== null && ROLE_RE.test(r.role) ? r.role : "other",
      state: r.state ?? "none",
      count: Number(r.count),
    })),
    limit: Number(limit.rows[0]!.limit),
  };
}

/** The peaks over the samples. Pure: tested without a database. */
export function summarise(samples: readonly Sample[]): ConnectionReport {
  if (samples.length === 0) throw new Error("no samples");
  const peakByRole: Record<string, number> = {};
  let peakConnections = 0;
  let peakActive = 0;
  for (const sample of samples) {
    const perRole = new Map<string, number>();
    let total = 0;
    let active = 0;
    for (const r of sample.rows) {
      perRole.set(r.role, (perRole.get(r.role) ?? 0) + r.count);
      total += r.count;
      if (r.state === "active") active += r.count;
    }
    for (const [role, count] of perRole) peakByRole[role] = Math.max(peakByRole[role] ?? 0, count);
    peakConnections = Math.max(peakConnections, total);
    peakActive = Math.max(peakActive, active);
  }
  const limit = samples[samples.length - 1]!.limit;
  return {
    samples: samples.length,
    limit,
    peakConnections,
    peakShare: Math.round((peakConnections / limit) * 1000) / 1000,
    headroom: limit - peakConnections,
    overThreshold: peakConnections > limit * RETURN_THRESHOLD,
    peakByRole: Object.fromEntries(Object.entries(peakByRole).sort(([a], [b]) => a.localeCompare(b))),
    peakActive,
  };
}
