import {
  afterRecompute,
  keyOf,
  markStale,
  planPass,
  type SnapshotKey,
  type SnapshotState,
} from "../domain/summary-snapshots.ts";

/** Storage of snapshot states (the table and its adapter are part 2 of C11). */
export interface SnapshotStore {
  load(key: SnapshotKey): Promise<SnapshotState | undefined>;
  save(state: SnapshotState): Promise<void>;
  stale(): Promise<SnapshotState[]>;
}

/** Recomputes one snapshot (net worth, history, report) from the module's own data; throws on failure. */
export type Recompute = (key: SnapshotKey) => Promise<void>;

/** A data-change event (a transaction, an account, a rate) reached the module: mark the affected snapshots stale. */
export async function onDataChanged(
  store: SnapshotStore,
  keys: readonly SnapshotKey[],
  now: () => Date,
): Promise<void> {
  const at = now();
  for (const key of keys) await store.save(markStale(await store.load(key), key, at));
}

/**
 * One job pass: recompute every stale snapshot. A failure leaves that key stale for the next pass and does not stop
 * the others; the failed keys are returned for the log.
 */
export async function runPass(
  store: SnapshotStore,
  recompute: Recompute,
  now: () => Date,
): Promise<string[]> {
  const failed: string[] = [];
  const states = new Map((await store.stale()).map((s) => [keyOf(s.key), s]));
  for (const key of planPass([...states.values()])) {
    const startedAt = now();
    try {
      await recompute(key);
    } catch {
      failed.push(keyOf(key));
      continue;
    }
    // Reload: a change during the recomputation moved `staleSince` after `startedAt`.
    const current = (await store.load(key)) ?? states.get(keyOf(key))!;
    await store.save(afterRecompute(current, startedAt, now()));
  }
  return failed;
}
