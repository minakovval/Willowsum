import {
  afterRecompute,
  keyOf,
  markStale,
  planPass,
  readState,
  SNAPSHOT_RECOMPUTE_BUDGET_MS,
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
  save(state: SnapshotState, loaded: SnapshotState | undefined, value?: unknown): Promise<boolean>;
  /** The state with the stored value (null before the first recomputation); undefined for a key never marked. */
  value(key: SnapshotKey): Promise<{ state: SnapshotState; value: unknown } | undefined>;
  /** The stale snapshots of one household. */
  stale(householdId: string): Promise<SnapshotState[]>;
}

/**
 * Recomputes one snapshot (net worth, history, report) and returns its value (undefined: nothing to store); throws on
 * failure. `signal` aborts when the recomputation outlives its budget; a calculator that ignores it is still cut off
 * (`runPass` stops waiting for it).
 */
export type Recompute = (key: SnapshotKey, signal: AbortSignal) => Promise<unknown>;

/** A conditional save lost this many times in a row means something else is wrong: fail instead of looping. */
export const MAX_SAVE_ATTEMPTS = 20;

/** Load, decide, conditionally save; again from the load while another change got in between. */
async function update(
  store: SnapshotStore,
  key: SnapshotKey,
  decide: (current: SnapshotState | undefined) => SnapshotState | null,
  value?: unknown,
): Promise<SnapshotState | null> {
  for (let attempt = 0; attempt < MAX_SAVE_ATTEMPTS; attempt += 1) {
    const loaded = await store.load(key);
    const next = decide(loaded);
    if (next === null) return null;
    if (await store.save(next, loaded, value)) return next;
  }
  throw new Error(`snapshot state of ${key.kind} kept changing: ${MAX_SAVE_ATTEMPTS} conditional saves lost`);
}

/** The kinds are locked in this order everywhere (events and the pass), so two transactions never wait for each other in a cycle. */
export const sortedByKind = <T extends { readonly kind: string }>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));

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
  // Locked in kind order, the order of the pass's saves: two transactions never wait for each other in a cycle.
  for (const key of sortedByKind(keys)) {
    const next = await update(store, key, (current) => markStale(current, key, at));
    if (next !== null) states.push(next);
  }
  return states;
}

/** `compute` raced against the remaining budget: a calculator that never ends is abandoned, not waited for. */
async function withinBudget(compute: Recompute, key: SnapshotKey, ms: number): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        controller.abort();
        reject(new Error("snapshot recomputation outlived its budget"));
      },
      Math.max(ms, 0),
    );
  });
  try {
    return await Promise.race([compute(key, controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One job pass over one household in two phases, so that no row lock is held while a calculator runs (the pass is one
 * job transaction): first every stale snapshot is recomputed, within the one budget `budgetMs` of the pass
 * (SNAPSHOT_RECOMPUTE_BUDGET_MS: what the deadline leaves after the wait for the pass), reading only; then the values and
 * states are saved key by key in kind order, each a short conditional write. A failure or an exhausted budget leaves
 * that key stale for the next pass and does not stop the others; the failed keys are returned for the log.
 */
export async function runPass(
  store: SnapshotStore,
  householdId: string,
  recompute: Recompute,
  now: () => Date,
  budgetMs: number = SNAPSHOT_RECOMPUTE_BUDGET_MS,
): Promise<string[]> {
  const failed: string[] = [];
  const passStart = now().getTime();
  const done: { key: SnapshotKey; startedAt: Date; value: unknown }[] = [];
  for (const key of planPass(await store.stale(householdId))) {
    const startedAt = now();
    const left = budgetMs - (startedAt.getTime() - passStart);
    if (left <= 0) {
      failed.push(keyOf(key));
      continue;
    }
    try {
      const value = await withinBudget(recompute, key, left);
      done.push({ key, startedAt, value });
    } catch {
      failed.push(keyOf(key));
    }
  }
  for (const { key, startedAt, value } of sortedByKind(done.map((d) => ({ ...d, kind: d.key.kind })))) {
    // Decided on the state as stored after the recomputation: a change that arrived while it ran moved `changedAt`
    // after `startedAt` (`staleSince` still holds the first change), so the key stays stale for the next pass. The save
    // is conditional: a change between this load and the save makes it retry on the fresh state.
    // A state erased meanwhile (the space's erasure) is not brought back.
    await update(
      store,
      key,
      (current) => (current === undefined ? null : afterRecompute(current, startedAt, now())),
      value,
    );
  }
  return failed;
}

/** A read answers from the snapshot, never from the source data: its value, whether a change is being applied. */
export async function readSnapshot(
  store: SnapshotStore,
  key: SnapshotKey,
): Promise<{ available: boolean; stale: boolean; computedAt: Date | null; value: unknown }> {
  const row = await store.value(key);
  const status = readState(row?.state);
  return {
    ...status,
    computedAt: row?.state.computedAt ?? null,
    value: status.available ? row!.value : null,
  };
}
