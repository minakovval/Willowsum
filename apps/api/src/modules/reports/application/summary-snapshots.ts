import {
  afterRecompute,
  keyOf,
  markStale,
  planPass,
  type SnapshotKey,
  type SnapshotState,
} from "../domain/summary-snapshots.ts";

/** Storage of snapshot states (the table adapter is adapters/db/snapshot-store.ts). */
export interface SnapshotStore {
  load(key: SnapshotKey): Promise<SnapshotState | undefined>;
  /**
   * Conditional save: stores `state` only while the stored row is still the `loaded` one (same `staleSince`, `changedAt` and
   * `computedAt`; nothing stored when `loaded` is undefined). False: another change got in between; the caller loads
   * again and decides again, so no change is lost.
   */
  save(state: SnapshotState, loaded: SnapshotState | undefined): Promise<boolean>;
  /** The stale snapshots of one household. */
  stale(householdId: string): Promise<SnapshotState[]>;
}

/** Recomputes one snapshot (net worth, history, report) from the module's own data; throws on failure. */
export type Recompute = (key: SnapshotKey) => Promise<void>;

/** A conditional save lost this many times in a row means something else is wrong: fail instead of looping. */
export const MAX_SAVE_ATTEMPTS = 20;

/** Load, decide, conditionally save; again from the load while another change got in between. */
async function update(
  store: SnapshotStore,
  key: SnapshotKey,
  decide: (current: SnapshotState | undefined) => SnapshotState | null,
): Promise<SnapshotState | null> {
  for (let attempt = 0; attempt < MAX_SAVE_ATTEMPTS; attempt += 1) {
    const loaded = await store.load(key);
    const next = decide(loaded);
    if (next === null) return null;
    if (await store.save(next, loaded)) return next;
  }
  throw new Error(`snapshot state of ${key.kind} kept changing: ${MAX_SAVE_ATTEMPTS} conditional saves lost`);
}

/**
 * A data-change event (a transaction, an account, a rate) reached the module: mark the affected snapshots stale.
 * Returns the new states, from which the caller plans the refresh job (`planRefresh`).
 */
export async function onDataChanged(
  store: SnapshotStore,
  keys: readonly SnapshotKey[],
  now: () => Date,
): Promise<SnapshotState[]> {
  const at = now();
  const states: SnapshotState[] = [];
  for (const key of keys) {
    const next = await update(store, key, (current) => markStale(current, key, at));
    if (next !== null) states.push(next);
  }
  return states;
}

/**
 * One job pass over one household: recompute every stale snapshot. A failure leaves that key stale for the next pass
 * and does not stop the others; the failed keys are returned for the log.
 */
export async function runPass(
  store: SnapshotStore,
  householdId: string,
  recompute: Recompute,
  now: () => Date,
): Promise<string[]> {
  const failed: string[] = [];
  for (const key of planPass(await store.stale(householdId))) {
    const startedAt = now();
    try {
      await recompute(key);
    } catch {
      failed.push(keyOf(key));
      continue;
    }
    // Decided on the state as stored after the recomputation: a change that arrived while it ran moved `changedAt`
    // after `startedAt` (`staleSince` still holds the first change), so the key stays stale for the next pass. The save
    // is conditional: a change between this load and the save makes it retry on the fresh state.
    // A state erased meanwhile (the space's erasure) is not brought back.
    await update(store, key, (current) =>
      current === undefined ? null : afterRecompute(current, startedAt, now()),
    );
  }
  return failed;
}
