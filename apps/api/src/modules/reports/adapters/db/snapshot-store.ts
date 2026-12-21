import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { SnapshotStore } from "../../application/index.ts";
import type { SnapshotKey, SnapshotKind, SnapshotState } from "../../domain/index.ts";

interface Row {
  household_id: string;
  kind: SnapshotKind;
  stale_since: Date | null;
  changed_at: Date | null;
  computed_at: Date | null;
  value?: unknown;
}

const COLUMNS = "household_id, kind, stale_since, changed_at, computed_at";

const toState = (r: Row): SnapshotState => ({
  key: { householdId: r.household_id, kind: r.kind },
  staleSince: r.stale_since,
  changedAt: r.changed_at,
  computedAt: r.computed_at,
});

/**
 * The snapshot states of one space in schema «reports» (migrations/0001_snapshot_states.sql), inside the caller's
 * household transaction. `save` is conditional: the row is written only while its `changed_at`, `computed_at` and
 * `stale_since` are still those of the state the caller loaded (a missing row only while there is none), so a change committed between
 * the caller's load and save is never overwritten; the caller loads again. Under READ COMMITTED the UPDATE waits for a
 * concurrent writer of the row and re-checks its condition on the committed row.
 */
export function databaseSnapshotStore(q: HouseholdQueryRunner): SnapshotStore {
  const own = (householdId: string): void => {
    if (householdId !== q.householdId) throw new Error("snapshot state of another space");
  };
  const load = async (key: SnapshotKey): Promise<SnapshotState | undefined> => {
    own(key.householdId);
    const { rows } = await q.query<Row>(
      `SELECT ${COLUMNS} FROM snapshot_states WHERE household_id = $1 AND kind = $2`,
      [key.householdId, key.kind],
    );
    return rows[0] === undefined ? undefined : toState(rows[0]);
  };
  return {
    load,
    save: async (state, loaded, value) => {
      own(state.key.householdId);
      const values = [
        state.key.householdId,
        state.key.kind,
        state.staleSince,
        state.changedAt,
        state.computedAt,
      ];
      // `value` undefined keeps the stored value; a value is stored as JSON in the same statement as the state.
      const json = value === undefined ? null : JSON.stringify(value);
      if (loaded === undefined) {
        const inserted = await q.query(
          `INSERT INTO snapshot_states (${COLUMNS}, value) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
           ON CONFLICT (household_id, kind) DO NOTHING`,
          [...values, json],
        );
        return inserted.rowCount === 1;
      }
      const updated = await q.query(
        `UPDATE snapshot_states SET stale_since = $3, changed_at = $4, computed_at = $5,
                value = CASE WHEN $9::boolean THEN $10::jsonb ELSE value END
          WHERE household_id = $1 AND kind = $2
            AND changed_at IS NOT DISTINCT FROM $6::timestamptz
            AND computed_at IS NOT DISTINCT FROM $7::timestamptz
            AND stale_since IS NOT DISTINCT FROM $8::timestamptz`,
        [
          ...values.slice(0, 5),
          loaded.changedAt,
          loaded.computedAt,
          loaded.staleSince,
          value !== undefined,
          json,
        ],
      );
      return updated.rowCount === 1;
    },
    value: async (key) => {
      own(key.householdId);
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS}, value FROM snapshot_states WHERE household_id = $1 AND kind = $2`,
        [key.householdId, key.kind],
      );
      const row = rows[0];
      return row === undefined ? undefined : { state: toState(row), value: row.value ?? null };
    },
    stale: async (householdId) => {
      own(householdId);
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS} FROM snapshot_states WHERE household_id = $1 AND stale_since IS NOT NULL
          ORDER BY stale_since`,
        [householdId],
      );
      return rows.map(toState);
    },
  };
}

/**
 * The space's snapshot kinds that new exchange rates move: those whose value uses a rate, those not computed yet, those
 * stale (a pass may be computing a new amount at the old rate now) and those stored before `usesRates` was written.
 * With `computedBefore`, only the ones computed before that moment (the daily catch-up of a missed update).
 */
export async function ratedKinds(
  q: HouseholdQueryRunner,
  computedBefore: Date | null,
): Promise<SnapshotKind[]> {
  const { rows } = await q.query<{ kind: SnapshotKind }>(
    `SELECT kind FROM snapshot_states
      WHERE household_id = $1 AND (value IS NULL OR stale_since IS NOT NULL
             OR coalesce((value->>'usesRates')::boolean, true))
        AND ($2::timestamptz IS NULL OR computed_at IS NULL OR computed_at < $2::timestamptz)
      ORDER BY kind`,
    [q.householdId, computedBefore],
  );
  return rows.map((r) => r.kind);
}
